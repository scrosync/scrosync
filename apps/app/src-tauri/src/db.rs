//! Fixed-path SQLite store for the desktop webview. All queries come from the bundled app; the
//! frontend cannot choose a database path or open another database.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;
use rusqlite::types::ValueRef;
use serde_json::{Map, Number, Value};

/// Managed database connection. The frontend serializes operations; the mutex keeps transactions
/// and single statements on one connection exclusive across Tauri command threads.
pub struct Db(pub Mutex<Connection>);

const MAX_SQL_BYTES: usize = 1_000_000;
const MAX_PARAMS: usize = 1_000;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub fn open(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(err)?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(err)?;
    conn.pragma_update(None, "synchronous", "NORMAL")
        .map_err(err)?;
    Ok(conn)
}

fn checked_sql(sql: &str) -> Result<&str, String> {
    if sql.is_empty() || sql.len() > MAX_SQL_BYTES {
        return Err("SQL statement is empty or too large.".into());
    }
    Ok(sql)
}

fn to_values(params: &[Value]) -> Result<Vec<rusqlite::types::Value>, String> {
    if params.len() > MAX_PARAMS {
        return Err("Too many SQL parameters.".into());
    }
    params
        .iter()
        .map(|v| match v {
            Value::Null => Ok(rusqlite::types::Value::Null),
            Value::String(s) => Ok(rusqlite::types::Value::Text(s.clone())),
            Value::Number(n) => number(n),
            _ => Err("SQL parameters must be strings, numbers or null.".into()),
        })
        .collect()
}

fn number(n: &Number) -> Result<rusqlite::types::Value, String> {
    if let Some(i) = n.as_i64() {
        return Ok(rusqlite::types::Value::Integer(i));
    }
    if let Some(u) = n.as_u64() {
        return i64::try_from(u)
            .map(rusqlite::types::Value::Integer)
            .map_err(|_| "SQL integer is out of range.".to_string());
    }
    n.as_f64()
        .map(rusqlite::types::Value::Real)
        .ok_or_else(|| "Unsupported SQL number.".into())
}

pub fn exec(conn: &Connection, sql: &str) -> Result<(), String> {
    conn.execute_batch(checked_sql(sql)?).map_err(err)
}

pub fn run(conn: &Connection, sql: &str, params: &[Value]) -> Result<(), String> {
    let values = to_values(params)?;
    conn.execute(checked_sql(sql)?, rusqlite::params_from_iter(values))
        .map_err(err)?;
    Ok(())
}

pub fn all(conn: &Connection, sql: &str, params: &[Value]) -> Result<Vec<Value>, String> {
    let values = to_values(params)?;
    let mut stmt = conn.prepare(checked_sql(sql)?).map_err(err)?;
    let columns: Vec<String> = stmt
        .column_names()
        .into_iter()
        .map(str::to_string)
        .collect();
    let mut rows = stmt
        .query(rusqlite::params_from_iter(values))
        .map_err(err)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(err)? {
        let mut obj = Map::new();
        for (i, name) in columns.iter().enumerate() {
            let cell = match row.get_ref(i).map_err(err)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) => Value::Number(n.into()),
                ValueRef::Real(f) => Number::from_f64(f)
                    .map(Value::Number)
                    .unwrap_or(Value::Null),
                ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
                ValueRef::Blob(_) => {
                    return Err("Blob columns are not supported by the desktop store.".into());
                }
            };
            obj.insert(name.clone(), cell);
        }
        out.push(Value::Object(obj));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executes_batches_and_round_trips_params() {
        let conn = Connection::open_in_memory().unwrap();
        exec(
            &conn,
            "CREATE TABLE t (k TEXT PRIMARY KEY, n INTEGER, r REAL);",
        )
        .unwrap();
        run(
            &conn,
            "INSERT INTO t (k, n, r) VALUES (?, ?, ?)",
            &[Value::String("a".into()), Value::from(3), Value::from(1.5)],
        )
        .unwrap();
        run(
            &conn,
            "INSERT INTO t (k, n, r) VALUES (?, ?, ?)",
            &[Value::String("b".into()), Value::Null, Value::Null],
        )
        .unwrap();
        let rows = all(&conn, "SELECT k, n, r FROM t ORDER BY k", &[]).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["k"], Value::String("a".into()));
        assert_eq!(rows[0]["n"], Value::from(3));
        assert_eq!(rows[0]["r"], Value::from(1.5));
        assert_eq!(rows[1]["n"], Value::Null);
    }

    #[test]
    fn rejects_bad_parameters() {
        let conn = Connection::open_in_memory().unwrap();
        exec(&conn, "CREATE TABLE t (k TEXT);").unwrap();
        assert!(run(&conn, "INSERT INTO t (k) VALUES (?)", &[Value::Bool(true)]).is_err());
        assert!(all(&conn, "SELECT 1", &vec![Value::Null; MAX_PARAMS + 1]).is_err());
        assert!(exec(&conn, "").is_err());
    }
}
