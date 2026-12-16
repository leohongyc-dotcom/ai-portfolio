from fastapi.testclient import TestClient

from main import app

client = TestClient(app)


def test_health():
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_models():
    r = client.get("/api/models")
    assert r.status_code == 200
    body = r.json()
    assert body["default"] in body["models"]
    assert body["default"] == "gpt-6.3-astra"
    assert "gpt-5.6-luna" in body["models"]
    assert all(not m.startswith("gpt-image") for m in body["models"])


def test_chat_rejects_unknown_model():
    r = client.post("/api/chat", json={"model": "not-a-model", "messages": [{"role": "user", "content": "hi"}]})
    assert r.status_code == 400


def test_chat_requires_user_last():
    r = client.post("/api/chat", json={"messages": [{"role": "assistant", "content": "hi"}]})
    assert r.status_code == 400


def test_chat_validates_message_length():
    r = client.post("/api/chat", json={"messages": [{"role": "user", "content": "x" * 2001}]})
    assert r.status_code == 422