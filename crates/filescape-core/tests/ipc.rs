use filescape_core::{
    ipc::{IndexedQuery, ScanPhase, Status},
    scan, Kind, Options, Progress, ScanError,
};
use serde_json::{from_value, json, to_value};
use std::sync::atomic::AtomicBool;

#[test]
fn status_preserves_wire_names_nulls_and_exact_bytes() {
    let status = Status {
        phase: ScanPhase::Scanning,
        progress: Progress {
            entries: 2,
            logical_bytes: 9_007_199_254_740_993,
            errors: 1,
            last_error: Some(ScanError::PermissionDenied),
            ..Progress::default()
        },
        last_directory: None,
        elapsed_ms: 125,
        root_id: None,
        error: None,
    };
    assert_eq!(
        to_value(status).unwrap(),
        json!({
            "phase": "scanning", "lastDirectory": null, "elapsedMs": 125,
            "rootId": null, "error": null,
            "progress": {
                "entries": 2, "logicalBytes": "9007199254740993", "errors": 1,
                "excluded": 0, "lastError": "permissionDenied"
            }
        })
    );
}

#[test]
fn node_byte_fields_are_nullable_decimal_strings() {
    let temp = tempfile::tempdir().unwrap();
    let index = scan(
        temp.path(),
        Options {
            include_hidden: true,
            stay_on_filesystem: true,
            excluded_names: &[],
        },
        &AtomicBool::new(false),
        |_| {},
    )
    .unwrap();
    let mut node = index.node(0).unwrap();
    node.allocated_bytes = Some(u64::MAX);
    node.descendant_bytes = Some(9_007_199_254_740_993);
    let wire = to_value(node).unwrap();
    assert_eq!(wire.get("logicalBytes"), Some(&json!(null)));
    assert_eq!(wire["allocatedBytes"], "18446744073709551615");
    assert_eq!(wire["descendantBytes"], "9007199254740993");
}

#[test]
fn query_discriminator_and_search_fields_match_the_browser() {
    let query = from_value::<IndexedQuery>(json!({
        "mode": "search", "name": "data", "extension": "csv",
        "kind": "file", "minimumBytes": "9007199254740993"
    }))
    .unwrap();
    assert!(matches!(query, IndexedQuery::Search {
        kind: Some(Kind::File), minimum_bytes: Some(bytes), ..
    } if bytes == "9007199254740993"));
    assert!(matches!(
        from_value::<IndexedQuery>(json!({"mode": "diagnostics"})),
        Ok(IndexedQuery::Diagnostics)
    ));
}
