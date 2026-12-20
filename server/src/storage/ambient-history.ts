const hourMs = 60 * 60 * 1000;
const historyWindowMs = 6 * hourMs;
const bucketMs = 15 * 60 * 1000;

type AmbientRow = {
  observed_at: number;
  temperature: number | null;
  humidity: number | null;
};
type AmbientStorage = Pick<SqlStorage, "exec">;

export function initializeAmbient(sql: AmbientStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS ambient_observations (
    device_id TEXT NOT NULL, observed_at INTEGER NOT NULL,
    temperature REAL, humidity REAL,
    PRIMARY KEY(device_id, observed_at)
  )`);
}

export function recordAmbient(
  sql: AmbientStorage,
  deviceId: string,
  now: number,
  temperature: number | null,
  humidity: number | null,
) {
  sql.exec(
    "DELETE FROM ambient_observations WHERE observed_at < ?",
    now - historyWindowMs,
  );
  sql.exec(
    `INSERT INTO ambient_observations (device_id, observed_at, temperature, humidity)
    VALUES (?, ?, ?, ?) ON CONFLICT(device_id, observed_at) DO UPDATE SET
    temperature=excluded.temperature, humidity=excluded.humidity`,
    deviceId,
    now,
    temperature,
    humidity,
  );
  // Keep the latest real observation in each fifteen-minute bucket.
  sql.exec(
    `DELETE FROM ambient_observations WHERE device_id = ? AND observed_at NOT IN
    (SELECT MAX(observed_at) FROM ambient_observations WHERE device_id = ?
     GROUP BY CAST(observed_at / ? AS INTEGER) ORDER BY MAX(observed_at) DESC LIMIT 24)`,
    deviceId,
    deviceId,
    bucketMs,
  );
}

export function readAmbient(
  sql: AmbientStorage,
  deviceId: string,
  now: number,
) {
  const rows = sql
    .exec<AmbientRow>(
      `SELECT observed_at, temperature, humidity FROM ambient_observations
    WHERE device_id = ? AND observed_at BETWEEN ? AND ? ORDER BY observed_at DESC LIMIT 24`,
      deviceId,
      now - historyWindowMs,
      now,
    )
    .toArray();
  const latest = rows[0];
  if (
    !latest ||
    latest.observed_at < now - hourMs ||
    (latest.temperature === null && latest.humidity === null)
  )
    return null;
  // Upgraded installations may still have multiple old observations in a bucket.
  const seen = new Set<number>();
  const history = rows
    .filter((row) => {
      const bucket = Math.floor(row.observed_at / bucketMs);
      if (seen.has(bucket)) return false;
      seen.add(bucket);
      return true;
    })
    .reverse()
    .map((row) => ({
      at: new Date(row.observed_at).toISOString(),
      temperatureC: row.temperature,
    }));
  return {
    temperatureC: latest.temperature,
    humidityPct: latest.humidity,
    observedAt: new Date(latest.observed_at).toISOString(),
    history,
  };
}
