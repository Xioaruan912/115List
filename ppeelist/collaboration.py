"""Append-only notices, independent review queue and Git snapshot checks."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from itertools import combinations
from pathlib import Path
import re
import subprocess

LOGS = ("docs/agents/codex.md", "docs/agents/agy.md")
ACTIVE = {"在做", "阻塞"}
REVIEW = {"已复查", "发现问题"}
SUBMITTED = {"完成", "待复查"}
STATES = ACTIVE | REVIEW | SUBMITTED


def cells(line):
    return [s.strip() for s in line.strip("|").split("|")]


@dataclass(frozen=True)
class Event:
    author: str
    time: str
    task: str
    state: str
    actions: str
    scope: str
    files: str
    evidence: str

    @property
    def leaves(self):
        return set(self.actions.split("、"))


def events(log, text):
    # Old rows are immutable. Expand legacy shorthand only for display.
    previous = {}
    for line in text.splitlines():
        if not line.startswith("|") or line.startswith(("| UTC ", "|---")):
            continue
        fields = cells(line)
        if len(fields) != 7 or not all(fields) or fields[2] not in STATES:
            raise ValueError(f"{log} 事件字段或状态无效")
        task = fields[1]
        for i in (3, 4, 5):
            if fields[i] == "同上" and task in previous:
                fields[i] = previous[task][i]
        previous[task] = fields
        yield Event(Path(log).stem, *fields)


def history(root, git, ref):
    versions = {}
    data = git(root, "log", ref, "--format=@@@%H", "-U0", "--", *LOGS)
    for line in data.splitlines():
        if line.startswith("@@@"):
            sha = line[3:]
        elif line.startswith("+| ") and len(cells(line[1:])) == 7:
            versions.setdefault(line[1:], sha)
    return versions


def dashboard(records, brief=False):
    # Deduplicate clones before selecting the latest event per task and author.
    owners, reviews = {}, {}
    for event in sorted(records, key=lambda e: e.time):
        if event.state in REVIEW:
            reviews[event.task] = event
        else:
            prior = owners.get(event.task)
            if prior and prior.author != event.author:
                print("任务号冲突", event.task, prior.author, event.author)
            owners[event.task] = event
    print("\n交叉复查队列（含未合入记录）")
    for task, e in sorted(owners.items(), key=lambda pair: pair[1].time, reverse=True):
        if e.state not in SUBMITTED:
            continue
        reviewer = "codex" if e.author == "agy" else "agy"
        reply = reviews.get(task)
        sha = records.get(e, "")
        valid = (reply and reply.author == reviewer and reply.time >= e.time
                 and sha and references(reply, sha))
        status = reply.state if valid else "待复查"
        if brief and status == "已复查":
            continue
        focus = reply if valid and status == "发现问题" else e
        print(status, task, e.author, "→", reviewer, sha[:8] or "尚未提交",
              focus.actions.split("、")[0] if brief else e.actions)
        if not brief:
            print("  ", e.scope, e.evidence)
        if reply and not brief:
            print("  复查" if valid else "  前版或未匹配的复查", reply.actions, reply.evidence)
    active = [e for e in owners.values() if e.state in ACTIVE]
    for a, b in combinations(active, 2):
        common = a.leaves & b.leaves
        if a.author != b.author and common:
            print("功能冲突", a.task, b.task, *sorted(common))
    for e in active:
        print(e.state, e.author, e.task, e.actions, e.scope, e.files)


def references(event, sha):
    return any(sha.startswith(token) for token in re.findall(r"\b[0-9a-f]{8,40}\b", event.scope + " " + event.evidence))


def read_logs(root, git, ref):
    versions = history(root, git, ref)
    result = {}
    for log in LOGS:
        try:
            text = git(root, "show", f"{ref}:{log}")
        except subprocess.CalledProcessError:
            continue
        result.update(collect(log, text, versions))
    return result


def collect(log, text, versions):
    lines = [line for line in text.splitlines()
             if line.startswith("|") and not line.startswith(("| UTC ", "|---"))]
    return {e: versions.get(line, "") for e, line in zip(events(log, text), lines)}


def check_changes(changes, rows, notices, patch):
    errors = []
    index = defaultdict(set)
    for node, _, _, paths, _ in rows:
        for path in paths:
            index[path].add(node)
    for path in sorted(changes - set(LOGS)):
        claims = [e for e in notices if path in e.files.split("、")]
        if not claims:
            errors.append(f"未登记文件 {path}")
            continue
        leaves = set().union(*(e.leaves for e in claims))
        nodes = {leaf.split("/")[0] for leaf in leaves}
        mapped = index[path].copy()
        if path.endswith("PlayerWorkspace.tsx"):
            diff = patch(path)
            if re.search(r"^[+ -]\s*<PausedPlayOrbit\s*\n[-+]\s*show=", diff, re.M):
                mapped.add("PLAY-02")
                if "PLAY-02/暂停浮钮" not in leaves:
                    errors.append(f"{path} 漏登记 PLAY-02/暂停浮钮")
            if re.search(r"^[+-]\s*canSkipIntro=", diff, re.M):
                mapped.add("PLAY-05")
                if "PLAY-05/剧集形态门控" not in leaves:
                    errors.append(f"{path} 漏登记 PLAY-05/剧集形态门控")
        if mapped and not mapped & nodes:
            message = f"{path} 请核对功能 " + "、".join(sorted(mapped))
            if len(mapped) == 1:
                errors.append(message)
            else:
                print("共享入口提醒", message)
    return errors


def gate(root, git, entries, base="HEAD", tip=""):
    """Use the index in hooks and committed blobs in CI, never unstaged notes."""
    target = [base, tip] if tip else ["--cached", base]

    def diff(*args):
        return git(root, "diff", "--no-renames", *target, *args)

    changes = set(diff("--name-only", "-z").split("\0")) - {""}
    if not changes:
        return
    errors, added = [], []
    old = read_logs(root, git, base)
    for log in LOGS:
        if log not in changes:
            continue
        before = git(root, "show", f"{base}:{log}")
        after = git(root, "show", f"{tip}:{log}")
        if not after.startswith(before):
            raise ValueError(f"{log} 只允许在末尾追加事件")
        tail = after[len(before):]
        if "同上" in tail or any(not line.startswith("| ") or line.startswith("| UTC ") or not line.endswith("|")
                               for line in tail.splitlines() if line.strip()):
            raise ValueError(f"{log} 新事件须完整填写，禁止同上或非表格文本")
        added.extend(events(log, tail))
    if not added:
        raise ValueError("缺少本次协作日志，请先登记任务")
    if len({e.author for e in added}) != 1:
        errors.append("不可代写对方日志")
    if not tip:
        configured = git(root, "config", "--local", "--default", "", "--get", "ppeelist.agent").strip()
        if configured and any(e.author != configured for e in added):
            errors.append(f"当前工作区作者为 {configured}，不能代写其他日志")
    pages = (git(root, "ls-tree", "-r", "--name-only", tip, "--", "docs/features") if tip
             else git(root, "ls-files", "--", "docs/features"))
    docs = {root / p: git(root, "show", f"{tip}:{p}") for p in pages.splitlines() if p.endswith(".md")}
    rows = list(entries(root, docs))
    keys = {node + "/" + action for node, _, actions, _, _ in rows for action in actions}
    owners = {e.task: e for e in old if e.state not in REVIEW}
    claims = {}
    for e in added:
        datetime.strptime(e.time, "%Y-%m-%d %H:%M")
        if any(not name or name.startswith("/") or ".." in Path(name).parts for name in e.files.split("、")):
            errors.append(f"{e.task} 文件须为仓库相对路径")
        if e in old or (e.task in owners and owners[e.task].time > e.time):
            errors.append(f"{e.task} 重复事件或时间倒退")
        if e.leaves - keys:
            errors.append(f"{e.task} 未知动作 {sorted(e.leaves - keys)}")
        owner = owners.get(e.task)
        if e.state in REVIEW:
            if (not owner or owner.author == e.author or owner.state not in SUBMITTED
                    or not old.get(owner) or not references(e, old[owner])):
                errors.append(f"{e.task} 仅对方可复查，须注明最新送审提交的至少 8 位哈希")
            continue
        if owner and owner.author != e.author:
            errors.append(f"{e.task} 任务号已被占用")
        if e.state in SUBMITTED and owner and owner.state not in ACTIVE:
            errors.append(f"{e.task} 再次送审前须重新登记在做")
        if not owner and e.state != "在做":
            errors.append(f"{e.task} 缺少在做记录")
        if e.state in SUBMITTED and owner and (e.leaves - owner.leaves):
            errors.append(f"{e.task} 新增动作请先追加在做记录")
        owners[e.task] = e
        if e.state in SUBMITTED:
            claims[e.task] = e
    if not tip:
        dashboard({**old, **dict.fromkeys(added, "")}, brief=True)
    errors.extend(check_changes(changes, rows, claims.values(), lambda path: diff("-U2", "--", path)))
    if errors:
        raise ValueError("\n".join(errors))
    print("协作检查通过", *sorted({e.task for e in added}))
