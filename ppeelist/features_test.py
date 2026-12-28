"""Isolated regressions for the feature index and cross-checkout notice board."""
import io
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from collaboration import LOGS, check_changes, events, gate
from features import entries, board, check, find, git, tree


class FeatureTreeTest(unittest.TestCase):
    def setUp(self):
        # A pre-commit hook can export a different index, worktree and git dir.
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        isolated = patch.dict(os.environ, env, clear=True)
        isolated.start()
        self.addCleanup(isolated.stop)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.index = self.root / "docs/features/player.md"
        self.code = self.root / "ppeelist-web/src/example.ts"
        self.init(self.root)
        self.index.parent.mkdir()
        self.index.write_text("# 影视库 / 播放器\n## 字幕\n"
                              "| SUB-01 | 选轨 | 切轨、关闭 | [入口](../../ppeelist-web/src/example.ts) | 不串轨 |\n")
        (self.root / "FEATURES.md").write_text("[播放器](docs/features/player.md)")
        (self.root / "AI-COLLAB.md").write_text("测试")

    def init(self, root):
        root.mkdir(exist_ok=True)
        git(root, "init", "-q")
        (root / "docs/agents").mkdir(parents=True)
        for actor in ("codex", "agy"):
            (root / f"docs/agents/{actor}.md").write_text("# 测试\n")
        code = root / "ppeelist-web/src/example.ts"
        code.parent.mkdir(parents=True)
        code.write_text("export {}")
        git(root, "add", ".")
        git(root, "-c", "user.name=fixture", "-c", "user.email=test@example.invalid",
            "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "fixture")

    def output(self, fn, *args):
        buf = io.StringIO()
        with redirect_stdout(buf):
            fn(self.root, *args)
        return buf.getvalue()

    def test_lookup_and_reverse(self):
        self.assertIn("1 个受检源码", self.output(check))
        self.assertNotIn("关闭", self.output(find, "SUB-01/切轨"))
        for term in ("影视库->播放器->字幕", "example.ts"):
            self.assertIn("SUB-01", self.output(find, term))
        self.assertIn("└─ SUB-01/关闭", self.output(tree, "影视库 -> 播放器 → 字幕"))
        with self.assertRaises(ValueError):
            find(self.root, "不存在")

    def test_drift(self):
        original = self.index.read_text()
        self.index.write_text(original * 2)
        with self.assertRaisesRegex(ValueError, "重复"):
            check(self.root)
        self.index.write_text(original)
        self.code.unlink()
        with self.assertRaisesRegex(ValueError, "入口不存在"):
            check(self.root)
        self.code.write_text("")
        self.code.with_name("new.ts").write_text("")
        git(self.root, "add", "ppeelist-web/src/new.ts")
        with self.assertRaisesRegex(ValueError, "new.ts"):
            check(self.root)

    def note(self, state, task="C1", action="SUB-01/切轨", evidence="验证通过", minute=1):
        return (f"| 2026-12-28 00:{minute:02} | {task} | {state} | {action} | PC 普通库 | "
                f"ppeelist-web/src/example.ts | {evidence} |\n")

    def stage(self, body, actor="codex"):
        log = f"docs/agents/{actor}.md"
        (self.root / log).write_text(git(self.root, "show", f"HEAD:{log}") + body)
        git(self.root, "add", log)

    def commit(self):
        git(self.root, "-c", "user.name=fixture", "-c", "user.email=test@example.invalid",
            "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "test")

    def prepare(self):
        git(self.root, "add", ".")
        self.commit()
        self.code.write_text("changed")
        git(self.root, "add", ".")
        return self.note("在做") + self.note("完成")

    def validate(self):
        return self.output(gate, git, entries)

    def test_index_only_and_history(self):
        task = self.prepare()
        self.stage(task.replace("验证通过", "同上"))
        (self.root / "docs/agents/codex.md").write_text("# 测试\n" + task)
        with self.assertRaisesRegex(ValueError, "同上"):
            self.validate()
        self.stage(task)
        self.assertIn("通过", self.validate())
        self.commit()
        self.assertIn("通过", self.output(gate, git, entries, "HEAD^", "HEAD"))
        log = self.root / "docs/agents/codex.md"
        log.write_text("# 改写历史\n")
        git(self.root, "add", ".")
        with self.assertRaisesRegex(ValueError, "只允许"):
            self.validate()

    def test_gate_rejects_partial_claims(self):
        task = self.prepare()
        with self.assertRaisesRegex(ValueError, "缺少"):
            self.validate()
        for body, reason in [(self.note("完成"), "在做"), (task.replace("切轨", "不存在"), "未知动作"),
                             (task.replace("example.ts", "other.ts"), "未登记文件"),
                             (self.note("在做"), "未登记文件")]:
            self.stage(body)
            with self.assertRaisesRegex(ValueError, reason):
                self.validate()

    def test_mapping_and_shared_workspace(self):
        rows = list(entries(self.root))
        file = "ppeelist-web/src/example.ts"
        wrong = list(events(LOGS[0], self.note("完成", action="LIB-01/其他")))
        self.assertIn("SUB-01", check_changes({file}, rows, wrong, None)[0])
        rows.append(("UI-01", "", [], [file], ""))
        self.assertEqual([], self.output_changes(rows, wrong, file))
        path = "PcPlayerWorkspace.tsx"
        change = "       <PausedPlayOrbit\n-    show={a}\n+    show={b}\n"
        claims = list(events(LOGS[0], self.note("完成").replace(file, path)))
        self.assertIn("暂停浮钮", check_changes({path}, [], claims, lambda _: change)[0])

    def output_changes(self, rows, wrong, file):
        buf = io.StringIO()
        with redirect_stdout(buf):
            errors = check_changes({file}, rows, wrong, None)
        self.assertIn("共享入口提醒", buf.getvalue())
        return errors

    def test_review_is_independent_and_versioned(self):
        task = self.prepare()
        self.stage(task)
        self.commit()
        sha = git(self.root, "rev-parse", "--short=8", "HEAD").strip()
        self.assertIn(f"待复查 C1 codex → agy {sha}", self.output(board))
        self.stage(self.note("已复查", evidence=sha))
        with self.assertRaisesRegex(ValueError, "仅对方"):
            self.validate()
        self.stage("")
        self.stage(self.note("已复查", evidence="deadbeef"), "agy")
        with self.assertRaisesRegex(ValueError, "最新送审"):
            self.validate()
        self.stage(self.note("发现问题", evidence=sha, minute=2), "agy")
        self.assertIn("通过", self.validate())
        self.assertIn("发现问题 C1", self.output(board))
        self.commit()
        self.stage(self.note("已复查", evidence=sha, minute=3), "agy")
        self.assertIn("已复查 C1", self.output(board))
        self.commit()
        self.stage(self.note("在做", minute=4) + self.note("待复查", minute=4))
        self.assertIn("通过", self.validate())
        self.assertIn("待复查 C1", self.output(board))

    def test_author_and_scope(self):
        body = self.prepare()
        self.stage(body)
        git(self.root, "config", "ppeelist.agent", "agy")
        with self.assertRaisesRegex(ValueError, "代写"):
            self.validate()
        git(self.root, "config", "ppeelist.agent", "codex")
        self.stage(self.note("在做") + self.note("完成", action="SUB-01/关闭"))
        with self.assertRaisesRegex(ValueError, "新增动作"):
            self.validate()

    def test_remote_queue(self):
        self.stage(self.note("在做") + self.note("完成"))
        self.commit()
        git(self.root, "update-ref", "refs/remotes/origin/main", "HEAD")
        git(self.root, "checkout", "--quiet", "--detach", "HEAD^")
        result = self.output(board)
        self.assertIn("远端新提交", result)
        self.assertIn("待复查 C1 codex → agy", result)
        self.assertEqual(result.count("待复查 C1"), 1)

    def test_leaf_conflict_without_file_overlap(self):
        self.stage(self.note("在做"))
        self.stage(self.note("在做", task="A1").replace("example.ts", "other.ts"), "agy")
        self.assertIn("功能冲突", self.output(board))
        self.stage(self.note("在做", task="A1", action="SUB-01/关闭"), "agy")
        self.assertNotIn("功能冲突", self.output(board))

    def test_board(self):
        with tempfile.TemporaryDirectory() as tmp:
            peer = Path(tmp).resolve()
            self.init(peer)
            git(self.root, "config", "ppeelist.peer", str(peer))
            note = "| 2026-12-24 00:01 | T1 | 在做 | SUB-01/切轨 | pc | example.ts | 合成数据 |\n"
            newer = note.replace("在做", "待复查")
            (peer / "docs/agents/agy.md").write_text(note + newer)
            for root in (self.root, peer):
                (root / "ppeelist-web/src/example.ts").write_text("changed")
            before = git(peer, "status", "--porcelain")
            result = self.output(board)
            self.assertIn("共同改动 ppeelist-web/src/example.ts", result)
            self.assertIn("待复查", result)
            self.assertNotIn("在做", result)
            self.assertEqual(before, git(peer, "status", "--porcelain"))


if __name__ == "__main__":
    unittest.main()
