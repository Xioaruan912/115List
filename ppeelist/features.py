#!/usr/bin/env python3
"""Read the feature map and collaboration notes. No network access or writes."""
import argparse
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOGS = ("docs/agents/codex.md", "docs/agents/agy.md")
LINK = re.compile(r"\]\(([^)#]+)(?:#[^)]*)?\)")
NODE = re.compile(r"[A-Z]+-[0-9]{2,}")
STATES = {"在做", "阻塞", "待复查", "已复查", "发现问题", "完成"}


def git(root, *args):
    return subprocess.run(
        ["git", "--no-optional-locks", "-C", str(root), *args],
        text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True,
    ).stdout


def cells(line):
    return [s.strip() for s in line.strip("|").split("|")]


def entries(root):
    seen = set()
    paths = set()
    for doc in sorted((root / "docs/features").glob("*.md")):
        title = group = ""
        for number, line in enumerate(doc.read_text(encoding="utf-8").splitlines(), 1):
            if line.startswith("# "):
                title = line[2:].replace(" / ", "/")
            if line.startswith("## "):
                group = line[3:]
            if not line.startswith("|") or line.startswith(("|---", "| 节点 |")):
                continue
            fields = cells(line)
            location = f"{doc.name}:{number}"
            if not title or not group or len(fields) != 5 or not all(fields):
                raise ValueError(f"{location} 功能行或上级标题不完整")
            node, branch, actions, code, check = fields
            if not NODE.fullmatch(node) or node in seen:
                raise ValueError(f"{location} 重复或无效编号 {node}")
            seen.add(node)
            refs = [(doc.parent / rel).resolve().relative_to(root).as_posix()
                    for rel in LINK.findall(code)]
            leaves = [x.strip() for x in actions.split("、")]
            if not refs or not all(leaves) or len(set(leaves)) != len(leaves):
                raise ValueError(f"{location} 缺入口或动作无效")
            path = f"{title}/{group}/{branch}"
            if path in paths:
                raise ValueError(f"{location} 路径重复 {path}")
            paths.add(path)
            yield node, path, leaves, refs, check


def check(root):
    rows = list(entries(root))
    indexed = {path for _, _, _, paths, _ in rows for path in paths}
    pages = sorted((root / "docs/features").glob("*.md"))
    index = (root / "FEATURES.md").read_text(encoding="utf-8")
    errors = []
    for page in pages:
        if page.relative_to(root).as_posix() not in LINK.findall(index):
            errors.append(f"分册未挂入总树 {page.name}")
    for page in pages + [root / s for s in ("FEATURES.md", "AI-COLLAB.md", *LOGS)]:
        content = page.read_text(encoding="utf-8")
        for link in LINK.findall(content):
            if "://" not in link and not (page.parent / link).exists():
                errors.append(f"{page.name} 入口不存在 {link}")
    roots = ("ppeelist-web/src/", "internal/ppeelist/", "server/handles/", "drivers/115/ppeelist_")
    files = git(root, "ls-files", "-z").split("\0")
    required = {f for f in files if (f.startswith(roots) or Path(f).name.startswith("ppeelist"))
                and f.endswith((".ts", ".tsx", ".css", ".go"))
                and ".test." not in f and not f.endswith(("_test.go", ".d.ts"))}
    errors.extend(f"请把源码挂到功能树 {f}" for f in sorted(required - indexed))
    for log in LOGS:
        for line in (root / log).read_text(encoding="utf-8").splitlines():
            if line.startswith("|") and not line.startswith(("| UTC ", "|---")):
                event = cells(line)
                if len(event) != 7 or not all(event) or event[2] not in STATES:
                    errors.append(f"{log} 事件字段或状态无效")
    if errors or not rows:
        raise ValueError("\n".join(errors) or "功能树为空")
    print(f"{len(pages)} 个分册，{len(rows)} 个节点，{sum(len(r[2]) for r in rows)} 个动作，"
          f"{len(required)} 个受检源码文件均已归类")


def normalize(query):
    return query.casefold().replace("→", "/").replace("->", "/").replace(" ", "")


def find(root, query):
    key = normalize(query)
    if not key:
        raise ValueError("请输入关键词")
    matched = False
    for node, path, actions, files, verify in entries(root):
        context = " ".join([node, path, *files]).casefold()
        hits = [a for a in actions if key in context or key in f"{node}/{a}".casefold()
                or key in f"{path}/{a}".casefold()]
        if hits:
            matched = True
            print(f"{node}  {path} → {'、'.join(hits)}\n  {'  '.join(files)}\n  验收  {verify}")
    if not matched:
        raise ValueError("未找到对应功能，请换关键词或先补充分册")


def tree(root, query):
    key = normalize(query or "")
    branches = {}
    for node, path, actions, _, _ in entries(root):
        if key and key not in f"{node} {path}".casefold():
            continue
        current = branches
        for part in path.split("/"):
            current = current.setdefault(part, {})
        current.update({f"{node}/{action}": {} for action in actions})
    if not branches:
        raise ValueError("未找到分支，请用 find 查动作")

    def emit(items, prefix=""):
        for i, (label, children) in enumerate(items.items(), 1):
            last = i == len(items)
            print(prefix + ("└─ " if last else "├─ ") + label)
            emit(children, prefix + ("   " if last else "│  "))

    emit(branches)


def recent(text):
    latest = {}
    for line in text.splitlines():
        event = cells(line)
        if len(event) == 7 and event[2] in STATES:
            latest[event[1]] = line
    return latest


def board(root):
    peer = subprocess.run(["git", "-C", str(root), "config", "--local", "--get", "ppeelist.peer"],
                          text=True, stdout=subprocess.PIPE).stdout.strip()
    workspaces = [("本地", root)]
    if peer:
        path = Path(peer).expanduser().resolve()
        if path != root and (path / ".git").exists():
            workspaces.append(("协作端", path))
        else:
            print("协作端不可用，请核对 ppeelist.peer")
    else:
        print("未配置 ppeelist.peer，仅查看本仓库及本地远端引用")
    mapping = list(entries(root))
    touched = set()
    shown = set()
    for label, repo in workspaces:
        head = git(repo, "log", "-1", "--format=%h %s").strip()
        print(f"\n{label}  {head}")
        changes = git(repo, "status", "--porcelain", "-z", "--no-renames", "-uall")
        names = {s[3:] for s in changes.split("\0") if s}
        print("工作区变更", *sorted(names or {"无"}))
        related = [node for node, _, _, refs, _ in mapping if names.intersection(refs)]
        if related:
            print("按文件推测的相关节点（以作者登记为准）", *related)
        common = touched & names
        if common:
            print("注意，共同改动", *sorted(common))
        touched.update(names)
        for log in LOGS:
            file = repo / log
            if not file.is_file():
                print(f"{log} 尚未在此工作区建立")
                continue
            records = recent(file.read_text(encoding="utf-8"))
            if not records:
                print(f"{log} 暂无事件")
            for line in records.values():
                if (log, line) not in shown:
                    print(Path(log).stem, line)
                    shown.add((log, line))
    print("\norigin/main（本地快照，使用前先 fetch）")
    try:
        print(git(root, "log", "-1", "--format=%h %s", "origin/main").strip())
    except subprocess.CalledProcessError:
        print("未获取远端引用")
        return
    for log in LOGS:
        try:
            remote = recent(git(root, "show", f"origin/main:{log}"))
        except subprocess.CalledProcessError:
            print(f"远端尚无 {log}")
            continue
        local = root / log
        history = local.read_text(encoding="utf-8").splitlines() if local.exists() else []
        for line in remote.values():
            if line not in history:
                print("本地日志未收录", Path(log).stem, line)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("check", help="检查树、入口及源码归类")
    sub.add_parser("find", help="查找编号、动作、树路径或源码").add_argument("query")
    sub.add_parser("tree", help="展开全部或指定分支").add_argument("query", nargs="?")
    sub.add_parser("board", help="查看协作日志和文件交集")
    opts = parser.parse_args()
    try:
        if opts.action == "find":
            find(ROOT, opts.query)
        elif opts.action == "tree":
            tree(ROOT, opts.query)
        elif opts.action == "board":
            board(ROOT)
        else:
            check(ROOT)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
