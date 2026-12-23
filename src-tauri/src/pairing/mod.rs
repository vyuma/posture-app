mod broadcast;
// Keep the dormant LAN listener available for protocol tests only (ADR 0001).
#[cfg(test)]
mod server;
mod state;
mod types;

pub use broadcast::{
    broadcast_ws_acquired_event, broadcast_ws_collection_reset, broadcast_ws_completed_event,
    broadcast_ws_state_event, disconnect_ws_clients, ws_connected_client_count,
};
pub use state::{
    AcquiredCharacterPayload, CharacterColorPayload, CollectionReset, CompletedMeasurement,
    PairingStateHandle, PostureTimelineSegmentPayload,
};
pub use types::{DesktopPairingStatus, PairingInfo};
