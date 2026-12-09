export default function AdminLoading() {
  return (
    <main className="shell" style={{ paddingTop: "2rem" }}>
      <div
        className="panel wabi-surface-warm"
        style={{
          marginBottom: "1.5rem",
          minHeight: "80px",
          background: "var(--surface-panel)",
          borderColor: "var(--border)",
        }}
      />
      <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
        {[1, 2, 3, 4, 5, 6, 7].map((i) => (
          <div
            key={i}
            style={{
              height: "56px",
              borderRadius: "8px",
              background: "var(--surface-inset)",
              border: "1px solid var(--border)",
            }}
          />
        ))}
      </div>
    </main>
  );
}
