from __future__ import annotations

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.services.transport import realtime_hub

router = APIRouter(tags=["realtime"])


@router.websocket("/ws/live")
async def websocket_live_stream(websocket: WebSocket) -> None:
    """Stream live WhatsApp messages, price runs, and cluster update events."""
    await realtime_hub.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        realtime_hub.disconnect(websocket)
    except Exception:
        realtime_hub.disconnect(websocket)
