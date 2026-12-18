import http.client
import os
import socketserver
import tempfile
import threading
import unittest

import server


class ServerHelpersTests(unittest.TestCase):
    def test_safe_int_clamps_values(self):
        self.assertEqual(server.safe_int("25", 4, 1, 8), 8)
        self.assertEqual(server.safe_int("3", 4, 1, 8), 3)
        self.assertEqual(server.safe_int("n/a", 4, 1, 8), 4)

    def test_validate_json_entries_requires_object_ids(self):
        self.assertTrue(server.validate_json_entries([{"id": "p1", "name": "Igrač"}]))
        self.assertTrue(server.validate_json_entries([]))
        self.assertFalse(server.validate_json_entries([{"name": "Bez ID-a"}]))
        self.assertFalse(server.validate_json_entries("not-a-list"))

    def test_json_list_round_trip_is_atomic_and_utf8(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "players.json")
            entries = [{"id": "p1", "name": "Igrač Živko"}]
            server.write_json_list(path, entries)
            self.assertEqual(server.read_json_list(path), entries)
            self.assertFalse(os.path.exists(path + ".tmp"))

    def test_deployment_files_exist(self):
        project_dir = os.path.dirname(os.path.dirname(__file__))
        for name in ("Dockerfile", "render.yaml", "Procfile", ".gitignore"):
            self.assertTrue(os.path.isfile(os.path.join(project_dir, name)), name)

    def test_player_names_are_not_exposed_by_http(self):
        with socketserver.ThreadingTCPServer(("127.0.0.1", 0), server.AppHandler) as httpd:
            worker = threading.Thread(target=httpd.serve_forever, daemon=True)
            worker.start()
            try:
                conn = http.client.HTTPConnection(*httpd.server_address, timeout=5)
                conn.request("GET", "/api/players")
                self.assertEqual(conn.getresponse().status, 404)
                conn.request("GET", "/players.json")
                self.assertEqual(conn.getresponse().status, 404)
                conn.request(
                    "POST",
                    "/api/players",
                    body='{"action":"replace","entries":[{"id":"p1","name":"Friend"}]}',
                    headers={"Content-Type": "application/json"},
                )
                self.assertEqual(conn.getresponse().status, 404)
                conn.close()
            finally:
                httpd.shutdown()


if __name__ == "__main__":
    unittest.main()
