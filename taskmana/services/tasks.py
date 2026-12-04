"""Service layer for task, link, schedule, and WBS operations."""

from __future__ import annotations

from collections import defaultdict, deque
from datetime import datetime, timezone

from sqlalchemy import func
from sqlmodel import Session, select

from taskmana.model import AuditLog, Link, LinkType, Task, TaskStatus, TaskType

_UNSET = object()


class DomainError(ValueError):
    """A user-correctable task graph or scheduling error."""


def _comparable_datetime(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def _validate_schedule(planned_start: datetime | None, deadline: datetime | None) -> None:
    if planned_start and deadline:
        if _comparable_datetime(planned_start) > _comparable_datetime(deadline):
            raise DomainError("Planned start must not be after deadline")


def _links_of_type(session: Session, link_type: LinkType) -> list[Link]:
    return list(session.exec(select(Link).where(Link.link_type == link_type)).all())


def _would_create_cycle(links: list[Link], from_task_id: int, to_task_id: int) -> bool:
    adjacency: dict[int, list[int]] = defaultdict(list)
    for link in links:
        adjacency[link.from_task_id].append(link.to_task_id)
    adjacency[from_task_id].append(to_task_id)
    stack = [to_task_id]
    visited: set[int] = set()
    while stack:
        task_id = stack.pop()
        if task_id == from_task_id:
            return True
        if task_id in visited:
            continue
        visited.add(task_id)
        stack.extend(adjacency.get(task_id, []))
    return False


def _validate_new_link(
    session: Session,
    from_task_id: int,
    to_task_id: int,
    link_type: LinkType,
    *,
    ignored_link_id: int | None = None,
) -> None:
    if from_task_id == to_task_id:
        raise DomainError("Cannot link a task to itself")
    if session.get(Task, from_task_id) is None:
        raise DomainError(f"Source task {from_task_id} not found")
    if session.get(Task, to_task_id) is None:
        raise DomainError(f"Target task {to_task_id} not found")

    typed_links = [
        link for link in _links_of_type(session, link_type)
        if link.id != ignored_link_id
    ]
    if any(
        link.from_task_id == from_task_id and link.to_task_id == to_task_id
        for link in typed_links
    ):
        raise DomainError(
            f"{link_type.value} link already exists between {from_task_id} → {to_task_id}"
        )
    if link_type == LinkType.CONTAINS:
        if any(link.to_task_id == to_task_id for link in typed_links):
            raise DomainError(f"Task {to_task_id} already has a WBS parent")
        if _would_create_cycle(typed_links, from_task_id, to_task_id):
            raise DomainError("WBS hierarchy cannot contain a cycle")
    if link_type == LinkType.BLOCKS:
        if _would_create_cycle(typed_links, from_task_id, to_task_id):
            raise DomainError("Task dependencies cannot contain a cycle")


def _contains_maps(session: Session) -> tuple[dict[int, int], dict[int, list[int]]]:
    parent_by_child: dict[int, int] = {}
    children_by_parent: dict[int, list[int]] = defaultdict(list)
    for link in _links_of_type(session, LinkType.CONTAINS):
        parent_by_child.setdefault(link.to_task_id, link.from_task_id)
        children_by_parent[link.from_task_id].append(link.to_task_id)
    return parent_by_child, children_by_parent


def _recompute_ancestor_schedules(session: Session, task_ids: set[int]) -> None:
    parent_by_child, children_by_parent = _contains_maps(session)
    pending: set[int] = set()
    for task_id in task_ids:
        current = parent_by_child.get(task_id)
        while current is not None and current not in pending:
            pending.add(current)
            current = parent_by_child.get(current)

    def depth(task_id: int) -> int:
        result = 0
        current = parent_by_child.get(task_id)
        seen: set[int] = set()
        while current is not None and current not in seen:
            seen.add(current)
            result += 1
            current = parent_by_child.get(current)
        return result

    for parent_id in sorted(pending, key=depth, reverse=True):
        parent = session.get(Task, parent_id)
        children = [session.get(Task, child_id) for child_id in children_by_parent[parent_id]]
        if parent is None or not children or any(child is None for child in children):
            continue
        scheduled = [
            child for child in children
            if child is not None and child.planned_start is not None and child.deadline is not None
        ]
        if len(scheduled) != len(children):
            parent.planned_start = None
            parent.deadline = None
        else:
            parent.planned_start = min(
                scheduled, key=lambda child: _comparable_datetime(child.planned_start)
            ).planned_start
            parent.deadline = max(
                scheduled, key=lambda child: _comparable_datetime(child.deadline)
            ).deadline
        parent.updated_at = datetime.now(timezone.utc)
        session.add(parent)


def _propagate_dependency_schedule(session: Session, starting_task_ids: set[int]) -> set[int]:
    links = _links_of_type(session, LinkType.BLOCKS)
    successors: dict[int, list[int]] = defaultdict(list)
    indegree: dict[int, int] = defaultdict(int)
    nodes: set[int] = set()
    for link in links:
        successors[link.from_task_id].append(link.to_task_id)
        indegree[link.to_task_id] += 1
        nodes.update((link.from_task_id, link.to_task_id))

    queue = deque(task_id for task_id in nodes if indegree[task_id] == 0)
    ordered: list[int] = []
    while queue:
        task_id = queue.popleft()
        ordered.append(task_id)
        for successor_id in successors.get(task_id, []):
            indegree[successor_id] -= 1
            if indegree[successor_id] == 0:
                queue.append(successor_id)
    if len(ordered) != len(nodes):
        raise DomainError("Task dependencies cannot contain a cycle")

    reachable = set(starting_task_ids)
    changed = set(starting_task_ids)
    for task_id in ordered:
        if task_id not in reachable:
            continue
        predecessor = session.get(Task, task_id)
        for successor_id in successors.get(task_id, []):
            reachable.add(successor_id)
            successor = session.get(Task, successor_id)
            if (
                predecessor is None or successor is None
                or predecessor.deadline is None
                or successor.planned_start is None or successor.deadline is None
            ):
                continue
            predecessor_finish = _comparable_datetime(predecessor.deadline)
            successor_start = _comparable_datetime(successor.planned_start)
            if successor_start < predecessor_finish:
                shift = predecessor_finish - successor_start
                successor.planned_start += shift
                successor.deadline += shift
                successor.updated_at = datetime.now(timezone.utc)
                session.add(successor)
                changed.add(successor_id)
    return changed


def create_task(
    session: Session,
    *,
    title: str,
    description: str | None = None,
    task_type: TaskType = TaskType.EXECUTION,
    tags: list[str] | None = None,
    source: str | None = None,
    status: TaskStatus = TaskStatus.TODO,
    planned_start: datetime | None = None,
    deadline: datetime | None = None,
    duration: int | None = None,
    people: list[str] | None = None,
    location: str | None = None,
    plan: str | None = None,
    log: str | None = None,
    review: str | None = None,
    position: int | None = None,
    wbs_position: int = 0,
) -> Task:
    """Create a task after validating its optional schedule."""
    _validate_schedule(planned_start, deadline)
    if position is None:
        current_top = session.exec(
            select(func.min(Task.position)).where(Task.status == status)
        ).one()
        position = (current_top if current_top is not None else 0) - 1
    task = Task(
        title=title,
        task_type=task_type,
        tags=tags or [],
        description=description,
        source=source,
        status=status,
        planned_start=planned_start,
        deadline=deadline,
        duration=duration,
        people=people or [],
        location=location,
        plan=plan,
        log=log,
        review=review,
        position=position,
        wbs_position=wbs_position,
    )
    session.add(task)
    session.commit()
    session.refresh(task)
    return task


def list_tasks(session: Session) -> list[Task]:
    """Return all tasks in board order."""
    return list(session.exec(select(Task).order_by(Task.position.asc(), Task.id.desc())).all())


def read_task(session: Session, task_id: int) -> Task | None:
    """Return a task by ID."""
    return session.get(Task, task_id)


def update_task(session: Session, task_id: int, **fields) -> Task | None:
    """Update mutable task fields and propagate schedule effects."""
    allowed = {
        "title", "description", "task_type", "tags", "source", "status",
        "planned_start", "deadline", "duration", "people", "location",
        "plan", "log", "review", "position", "wbs_position",
    }
    task = session.get(Task, task_id)
    if task is None:
        return None
    schedule_fields = {"planned_start", "deadline"} & fields.keys()
    if schedule_fields:
        has_children = session.exec(
            select(Link).where(
                Link.from_task_id == task_id,
                Link.link_type == LinkType.CONTAINS,
            )
        ).first()
        if has_children:
            raise DomainError("Summary task dates are derived from WBS children")
        _validate_schedule(
            fields.get("planned_start", task.planned_start),
            fields.get("deadline", task.deadline),
        )
    for key, value in fields.items():
        if key in allowed:
            setattr(task, key, value)
    task.updated_at = datetime.now(timezone.utc)
    session.add(task)
    if schedule_fields:
        session.flush()
        changed_ids = _propagate_dependency_schedule(session, {task_id})
        _recompute_ancestor_schedules(session, changed_ids)
    session.commit()
    session.refresh(task)
    return task


def delete_task(session: Session, task_id: int) -> bool:
    """Hard-delete a task and all associated links."""
    task = session.get(Task, task_id)
    if task is None:
        return False
    links = session.exec(
        select(Link).where((Link.from_task_id == task_id) | (Link.to_task_id == task_id))
    ).all()
    affected = {
        link.from_task_id for link in links
        if link.link_type == LinkType.CONTAINS and link.from_task_id != task_id
    }
    for link in links:
        session.delete(link)
    session.delete(task)
    session.flush()
    _recompute_ancestor_schedules(session, affected)
    session.commit()
    return True


def create_link(
    session: Session,
    from_task_id: int,
    to_task_id: int,
    link_type: LinkType,
    *,
    note: str | None = None,
) -> tuple[Link | None, str | None]:
    """Create a validated link between two tasks."""
    try:
        _validate_new_link(session, from_task_id, to_task_id, link_type)
    except DomainError as error:
        return (None, str(error))
    link = Link(
        from_task_id=from_task_id,
        to_task_id=to_task_id,
        link_type=link_type,
        note=note,
    )
    session.add(link)
    session.flush()
    if link_type == LinkType.CONTAINS:
        _recompute_ancestor_schedules(session, {to_task_id})
    elif link_type == LinkType.BLOCKS:
        changed_ids = _propagate_dependency_schedule(session, {from_task_id})
        _recompute_ancestor_schedules(session, changed_ids)
    session.commit()
    session.refresh(link)
    return (link, None)


def read_link(session: Session, link_id: int) -> Link | None:
    """Return a link by ID."""
    return session.get(Link, link_id)


def list_links(session: Session) -> list[Link]:
    """Return all links, newest first."""
    return list(session.exec(select(Link).order_by(Link.id.desc())).all())


def update_link(
    session: Session,
    link_id: int,
    *,
    link_type: LinkType | None | object = _UNSET,
    note: str | None | object = _UNSET,
) -> Link | None:
    """Update a link type or note after revalidating graph constraints."""
    link = session.get(Link, link_id)
    if link is None:
        return None
    old_type = link.link_type
    if link_type is not _UNSET and link_type is not None:
        _validate_new_link(
            session,
            link.from_task_id,
            link.to_task_id,
            link_type,
            ignored_link_id=link.id,
        )
        link.link_type = link_type
    if note is not _UNSET:
        link.note = note
    session.add(link)
    session.flush()
    if old_type == LinkType.CONTAINS or link.link_type == LinkType.CONTAINS:
        _recompute_ancestor_schedules(session, {link.from_task_id, link.to_task_id})
    if link.link_type == LinkType.BLOCKS:
        changed_ids = _propagate_dependency_schedule(session, {link.from_task_id})
        _recompute_ancestor_schedules(session, changed_ids)
    session.commit()
    session.refresh(link)
    return link


def delete_link(session: Session, link_id: int) -> tuple[Link | None, str | None]:
    """Hard-delete a link by ID."""
    link = session.get(Link, link_id)
    if link is None:
        return (None, "Link not found")
    from_task_id = link.from_task_id
    to_task_id = link.to_task_id
    link_type = link.link_type
    session.delete(link)
    session.flush()
    if link_type == LinkType.CONTAINS:
        _recompute_ancestor_schedules(session, {from_task_id, to_task_id})
    session.commit()
    return (link, None)


def move_task_in_wbs(
    session: Session,
    task_id: int,
    parent_task_id: int | None,
    wbs_position: int,
) -> Task:
    """Move a task to a WBS parent/root and normalize sibling ordering."""
    task = session.get(Task, task_id)
    if task is None:
        raise DomainError(f"Task {task_id} not found")
    if parent_task_id == task_id:
        raise DomainError("Cannot make a task its own WBS parent")
    if parent_task_id is not None and session.get(Task, parent_task_id) is None:
        raise DomainError(f"Parent task {parent_task_id} not found")
    contains_links = _links_of_type(session, LinkType.CONTAINS)
    current_link = next((link for link in contains_links if link.to_task_id == task_id), None)
    old_parent_id = current_link.from_task_id if current_link else None
    remaining = [link for link in contains_links if current_link is None or link.id != current_link.id]
    if parent_task_id is not None and _would_create_cycle(remaining, parent_task_id, task_id):
        raise DomainError("WBS hierarchy cannot contain a cycle")
    if current_link and old_parent_id != parent_task_id:
        session.delete(current_link)
        current_link = None
    if parent_task_id is not None and current_link is None:
        session.add(Link(
            from_task_id=parent_task_id,
            to_task_id=task_id,
            link_type=LinkType.CONTAINS,
        ))
    session.flush()
    parent_by_child, _ = _contains_maps(session)
    siblings = [
        candidate for candidate in session.exec(select(Task)).all()
        if candidate.id != task_id and parent_by_child.get(candidate.id) == parent_task_id
    ]
    siblings.sort(key=lambda candidate: (candidate.wbs_position, candidate.id))
    insert_at = max(0, min(wbs_position, len(siblings)))
    siblings.insert(insert_at, task)
    for index, sibling in enumerate(siblings):
        sibling.wbs_position = index
        sibling.updated_at = datetime.now(timezone.utc)
        session.add(sibling)
    affected = {task_id}
    if old_parent_id is not None:
        affected.add(old_parent_id)
    if parent_task_id is not None:
        affected.add(parent_task_id)
    _recompute_ancestor_schedules(session, affected)
    session.commit()
    session.refresh(task)
    return task


def graph_diagnostics(session: Session) -> list[dict]:
    """Report historical WBS/dependency conflicts without mutating data."""
    diagnostics: list[dict] = []
    contains_links = _links_of_type(session, LinkType.CONTAINS)
    parents: dict[int, list[Link]] = defaultdict(list)
    for link in contains_links:
        parents[link.to_task_id].append(link)
    for task_id, links in parents.items():
        if len(links) > 1:
            diagnostics.append({
                "type": "multiple_wbs_parents",
                "task_ids": [task_id, *[link.from_task_id for link in links]],
                "link_ids": [link.id for link in links],
            })
    for link_type in (LinkType.CONTAINS, LinkType.BLOCKS):
        typed_links = _links_of_type(session, link_type)
        for link in typed_links:
            others = [candidate for candidate in typed_links if candidate.id != link.id]
            if _would_create_cycle(others, link.from_task_id, link.to_task_id):
                diagnostics.append({
                    "type": f"{link_type.value}_cycle",
                    "task_ids": [link.from_task_id, link.to_task_id],
                    "link_ids": [link.id],
                })
    return diagnostics


def list_audit_logs(
    session: Session,
    *,
    entity_type: str | None = None,
    entity_id: int | None = None,
    action: str | None = None,
    limit: int = 100,
) -> list[AuditLog]:
    """Return audit logs, newest first, with optional filters."""
    statement = select(AuditLog)
    if entity_type:
        statement = statement.where(AuditLog.entity_type == entity_type)
    if entity_id is not None:
        statement = statement.where(AuditLog.entity_id == entity_id)
    if action:
        statement = statement.where(AuditLog.action == action)
    statement = statement.order_by(AuditLog.id.desc()).limit(limit)
    return list(session.exec(statement).all())


def read_audit_log(session: Session, audit_id: int) -> AuditLog | None:
    """Return a single audit log by ID."""
    return session.get(AuditLog, audit_id)