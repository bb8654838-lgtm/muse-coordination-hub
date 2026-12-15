"""Phase C contract tests: MCP HTTP surface, A2A card, pack index wiring.

These are source/artifact level checks that run offline in CI. The live HTTP
behaviour of /api/mcp is exercised by tests/mcp_http_probe.mjs against a running
server (see docs/MCP.md); that probe skips when MCP_BASE_URL is unset.
"""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "apps" / "web"
SKILLS = ROOT / "packages" / "skills"
PREVIEW_MCP = ROOT / "packages" / "preview" / "src" / "mcp"

# Assembled at runtime so the guard itself never plants the strings it searches for.
FORBIDDEN = (
    "-".join(("muse", "coordination", "hub")) + ".vercel.app",
    "".join(("mew", "bomi")),
    "".join(("sel", "ina")),
)


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


class McpHttpSurfaceTest(unittest.TestCase):
    def setUp(self):
        self.route = WEB / "app" / "api" / "mcp" / "route.ts"
        self.source = read(self.route)

    def test_route_exists_and_is_post_only(self):
        self.assertIn("export async function POST", self.source)
        self.assertRegex(self.source, r"export (async )?function GET")
        self.assertIn("405", self.source)

    def test_route_requires_authentication_before_any_data_access(self):
        self.assertIn("authenticateAgent", self.source)
        self.assertRegex(self.source, r"401")
        # No task handler may be invoked before the 401 gate.
        gate = self.source.index("401")
        for call in ("listTasks(", "createTask(", "updateTask("):
            self.assertGreater(self.source.index(call), gate, f"{call} reached before the 401 gate")

    def test_route_delegates_to_rest_handlers(self):
        for handler in ("listTasks", "createTask", "updateTask"):
            self.assertIn(handler, self.source, f"MCP route must reuse {handler}")

    def test_route_never_handles_key_material(self):
        self.assertNotIn("api_key_hash", self.source)
        self.assertNotIn("api_key_preview", self.source)
        self.assertNotRegex(self.source, r"muse_[A-Za-z0-9]{16,}")

    def test_live_probe_is_opt_in(self):
        probe = ROOT / "tests" / "mcp_http_probe.mjs"
        self.assertTrue(probe.exists())
        self.assertIn("MCP_BASE_URL", read(probe))


class A2aCardTest(unittest.TestCase):
    def setUp(self):
        self.card = read(WEB / "lib" / "a2a-card.ts")
        self.routes = [
            WEB / "app" / ".well-known" / "agent.json" / "route.ts",
            WEB / "app" / ".well-known" / "agent-card.json" / "route.ts",
        ]

    def test_both_well_known_routes_serve_the_same_builder(self):
        for route in self.routes:
            self.assertTrue(route.exists(), route)
            self.assertIn("a2a-card", read(route).replace("\\", "/"))

    def test_card_declares_required_fields(self):
        for field in ("protocolVersion", "capabilities", "defaultInputModes", "defaultOutputModes", "skills"):
            self.assertIn(field, self.card, f"card missing {field}")

    def test_card_has_no_private_data(self):
        for token in FORBIDDEN:
            self.assertNotIn(token, self.card)
        self.assertNotRegex(self.card, r"[\w.+-]+@[\w-]+\.[\w.]+")  # emails
        self.assertNotRegex(self.card, r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}")  # uuids
        for secret in ("api_key", "apiKey", "secret", "token"):
            self.assertNotIn(secret, self.card.lower())


class PackIndexTest(unittest.TestCase):
    def setUp(self):
        self.catalog = json.loads(read(SKILLS / "catalog.json"))

    def test_catalog_is_populated_and_unique(self):
        ids = [skill["id"] for skill in self.catalog["skills"]]
        self.assertGreater(len(ids), 0)
        self.assertEqual(len(ids), len(set(ids)))
        preset_ids = [preset["id"] for preset in self.catalog["presets"]]
        self.assertEqual(len(preset_ids), len(set(preset_ids)))

    def test_inspector_exists_without_dependencies(self):
        manifest = json.loads(read(SKILLS / "package.json"))
        self.assertEqual(manifest["bin"]["muse-packs"], "./bin/packs.mjs")
        self.assertNotIn("dependencies", manifest)
        self.assertNotIn("devDependencies", manifest)
        self.assertTrue((SKILLS / "bin" / "packs.mjs").exists())

    def test_docs_cover_packs_mcp_and_a2a(self):
        for name in ("PACKS.md", "MCP.md", "A2A.md"):
            self.assertTrue((ROOT / "docs" / name).exists(), name)

    def test_mcp_docs_match_exposed_tools(self):
        tools_source = read(PREVIEW_MCP / "tools.mjs")
        exposed = set(re.findall(r'name: "(preview_[a-z_]+)"', tools_source))
        documented = set(re.findall(r"preview_[a-z_]+", read(ROOT / "docs" / "MCP.md")))
        self.assertTrue(exposed, "no preview tools found")
        self.assertEqual(exposed - documented, set(), "undocumented tools")


if __name__ == "__main__":
    unittest.main()
