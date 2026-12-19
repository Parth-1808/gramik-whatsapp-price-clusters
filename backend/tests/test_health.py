from fastapi.testclient import TestClient

from app.main import app


def test_health_endpoint_returns_ok() -> None:
    """Verify the FastAPI app boots and confirms database connectivity."""
    with TestClient(app) as client:
        response = client.get("/api/health")

    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["database"]["connected"] is True
    assert payload["database"]["dialect"] in {"sqlite", "postgresql"}
    assert payload["whatsapp_mode"] in {"simulator", "meta"}
