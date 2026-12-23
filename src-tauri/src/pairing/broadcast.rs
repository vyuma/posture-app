use std::{
    io::Write,
    net::TcpStream,
    sync::{Arc, Mutex, OnceLock},
    thread,
};

use super::state::{AcquiredCharacterPayload, PairingStateHandle};

pub(super) type WsSink = Arc<Mutex<Vec<TcpStream>>>;
pub(super) static WS_SINK: OnceLock<WsSink> = OnceLock::new();

/// WS クライアント数（`get_pairing_status` で上書きする）
pub fn ws_connected_client_count() -> usize {
    WS_SINK
        .get()
        .map(|sink| sink.lock().expect("ws sink poisoned").len())
        .unwrap_or(0)
}

/// デスクトップ側のデバッグ操作で接続中のスマホ WebSocket を閉じる
pub fn disconnect_ws_clients() {
    if let Some(sink) = WS_SINK.get() {
        clear_ws_sink(sink);
    }
}

pub(super) fn clear_ws_sink(ws_sink: &WsSink) {
    let mut clients = ws_sink.lock().expect("ws sink poisoned");
    for client in clients.iter() {
        let _ = client.shutdown(std::net::Shutdown::Both);
    }
    clients.clear();
}

pub fn broadcast_ws_state_event(state: &PairingStateHandle, event_type: &str) {
    if let Some(ws_sink) = WS_SINK.get() {
        let event = state.build_ws_event(event_type);
        if event_type == "disconnected" {
            broadcast_ws_event(ws_sink, &event);
            return;
        }
        let sink = ws_sink.clone();
        thread::spawn(move || broadcast_ws_event(&sink, &event));
    }
}

pub fn broadcast_ws_acquired_event(state: &PairingStateHandle, payload: AcquiredCharacterPayload) {
    if let Some(ws_sink) = WS_SINK.get() {
        let event = state.create_acquired_event(payload);
        let sink = ws_sink.clone();
        thread::spawn(move || broadcast_ws_event(&sink, &event));
    }
}

pub fn broadcast_ws_collection_reset(
    state: &PairingStateHandle,
    reset: super::state::CollectionReset,
) {
    let event = state.create_collection_reset_event(reset);
    if let Some(sink) = WS_SINK.get() {
        let sink = sink.clone();
        thread::spawn(move || broadcast_ws_event(&sink, &event));
    }
}

pub fn broadcast_ws_completed_event(
    state: &PairingStateHandle,
    result: super::state::CompletedMeasurement,
) {
    let event = state.create_completed_event(result);
    if let Some(sink) = WS_SINK.get() {
        let sink = sink.clone();
        thread::spawn(move || broadcast_ws_event(&sink, &event));
    }
}

pub(super) fn broadcast_ws_event(ws_sink: &WsSink, event: &impl serde::Serialize) {
    let payload = match serde_json::to_string(event) {
        Ok(payload) => payload,
        Err(error) => {
            eprintln!("failed to serialize websocket event: {error}");
            return;
        }
    };

    let mut clients = ws_sink.lock().expect("ws sink poisoned");
    clients.retain_mut(|client| write_websocket_text_frame(client, &payload).is_ok());
}

pub(super) fn write_websocket_text_frame(stream: &mut TcpStream, text: &str) -> Result<(), String> {
    let payload = text.as_bytes();
    let payload_len = payload.len();

    let mut frame = Vec::with_capacity(payload_len + 10);
    frame.push(0x81);

    if payload_len <= 125 {
        frame.push(payload_len as u8);
    } else if payload_len <= 65535 {
        frame.push(126);
        frame.extend_from_slice(&(payload_len as u16).to_be_bytes());
    } else {
        frame.push(127);
        frame.extend_from_slice(&(payload_len as u64).to_be_bytes());
    }

    frame.extend_from_slice(payload);

    stream.write_all(&frame).map_err(|error| error.to_string())
}
