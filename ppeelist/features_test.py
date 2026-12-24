"""Isolated regressions for the feature index and cross-checkout notice board."""
import io
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from features import board, check, find, git, recent, tree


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

    def test_board(self):
        with tempfile.TemporaryDirectory() as tmp:
            peer = Path(tmp).resolve()
            self.init(peer)
            git(self.root, "config", "ppeelist.peer", str(peer))
            note = "| 2026-12-24 00:01 | T1 | 在做 | SUB-01/切轨 | pc | example.ts | 合成数据 |\n"
            newer = note.replace("在做", "待复查")
            self.assertEqual(recent(note + newer)["T1"], newer.strip())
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
