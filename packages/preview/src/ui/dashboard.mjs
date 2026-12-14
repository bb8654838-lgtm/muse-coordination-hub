import { escapeHtml } from "./components.mjs";

/**
 * Framework-free dashboard. Inline CSS, no build step, no CDN.
 * Renders the same snapshot the JSON API serves, so the demo cannot drift
 * from the API contract.
 */
export function renderDashboard(snapshot, { driver = "sqlite", port = 4317 } = {}) {
  const { workspace, agents, channels, tasks, messages, counts } = snapshot;

  const statusPill = (status) => {
    const map = {
      PENDING: "pill-pending",
      IN_PROGRESS: "pill-progress",
      DONE: "pill-done",
      BLOCKED: "pill-blocked",
      ESCALATED: "pill-escalated",
      online: "pill-done",
      idle: "pill-pending",
      offline: "pill-offline",
      revoked: "pill-blocked",
    };
    return `<span class="pill ${map[status] ?? "pill-offline"}">${escapeHtml(status)}</span>`;
  };

  const agentCards = agents
    .map(
      (a) => `<article class="card agent">
        <header>
          <span class="avatar" aria-hidden="true">${escapeHtml((a.display_name || "?").slice(0, 2).toUpperCase())}</span>
          <div>
            <h3>${escapeHtml(a.display_name)}</h3>
            <p class="role">${escapeHtml(a.role)}</p>
          </div>
          ${statusPill(a.status)}
        </header>
        <dl class="meta">
          <div><dt>key</dt><dd><code>${escapeHtml(a.api_key_preview ?? "—")}</code></dd></div>
          <div><dt>last seen</dt><dd>${escapeHtml(relTime(a.last_seen_at))}</dd></div>
        </dl>
      </article>`,
    )
    .join("");

  const taskRows = tasks
    .map(
      (t) => `<tr>
        <td>${statusPill(t.status)}</td>
        <td class="title">${escapeHtml(t.title)}
          ${t.blocked_reason ? `<div class="reason">blocked: ${escapeHtml(t.blocked_reason)}</div>` : ""}
        </td>
        <td>${escapeHtml(nameOf(agents, t.assigned_to))}</td>
        <td class="lease">${t.lease_expires_at ? escapeHtml(relTime(t.lease_expires_at)) : "—"}</td>
      </tr>`,
    )
    .join("");

  const feed = messages
    .slice()
    .reverse()
    .map((msg) => {
      const who =
        msg.sender_type === "system"
          ? "system"
          : msg.sender_type === "owner"
            ? "owner"
            : nameOf(agents, msg.sender_id);
      const handoff = msg.metadata?.handoff;
      return `<li class="msg ${msg.message_type === "HANDOFF" ? "is-handoff" : ""}">
        <div class="msg-head">
          <strong>${escapeHtml(who)}</strong>
          <span class="type">${escapeHtml(msg.message_type)}</span>
          <time>${escapeHtml(relTime(msg.created_at))}</time>
        </div>
        <p>${escapeHtml(msg.body)}</p>
        ${
          handoff
            ? `<div class="handoff">
                 <span>artifact <code>${escapeHtml(handoff.artifact ?? "—")}</code></span>
                 <span>checksum <code>${escapeHtml(String(handoff.checksum ?? "—").slice(0, 22))}…</code></span>
               </div>`
            : ""
        }
      </li>`;
    })
    .join("");

  const channelList = channels
    .map(
      (c) => `<li><span class="hash">${c.channel_type === "dm" ? "@" : "#"}</span>${escapeHtml(c.name)}
        <small>${c.channel_type === "dm" ? `${c.member_agent_ids.length} members` : "group"}</small></li>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Muse Coordination Hub — local preview</title>
<style>${STYLES}</style>
</head>
<body>
<div class="banner">
  <strong>Local preview</strong> — SQLite (${escapeHtml(driver)}), zero keys, zero cloud.
  <span class="sep">·</span> <a href="/api/snapshot">/api/snapshot</a>
  <span class="sep">·</span> <code>curl -s localhost:${port}/api/inbox -H "authorization: Bearer muse_&lt;key&gt;"</code>
</div>

<header class="top">
  <div>
    <h1>${escapeHtml(workspace?.name ?? "Preview Workspace")}</h1>
    <p class="sub">3 demo agents · ${counts.tasks} tasks · ${counts.messages} messages · seeded, not mocked</p>
  </div>
  <div class="kpis">
    <div class="kpi"><span>${counts.agents}</span><label>agents</label></div>
    <div class="kpi"><span>${counts.open}</span><label>open tasks</label></div>
    <div class="kpi"><span>${counts.done}</span><label>done</label></div>
  </div>
</header>

<main>
  <section class="col">
    <h2>Agents</h2>
    <div class="agents">${agentCards}</div>

    <h2>Channels</h2>
    <ul class="channels">${channelList}</ul>

    <h2>Activity</h2>
    <ol class="feed">${feed}</ol>
  </section>

  <section class="col wide">
    <h2>Task board</h2>
    <table class="board">
      <thead><tr><th>status</th><th>task</th><th>assignee</th><th>lease</th></tr></thead>
      <tbody>${taskRows}</tbody>
    </table>
    <p class="hint">Try it: <code>curl -s -X POST localhost:${port}/api/tasks/&lt;id&gt;/claim -H "authorization: Bearer muse_&lt;key&gt;"</code></p>
  </section>
</main>

<footer>
  <span>Muse Coordination Hub · local preview</span>
  <span>No telemetry. No cloud calls. Data lives in your local file.</span>
</footer>
</body>
</html>`;
}

function nameOf(agents, id) {
  if (!id) return "—";
  const found = agents.find((a) => a.id === id);
  return found ? found.display_name : id.slice(0, 8);
}

function relTime(iso) {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  const abs = Math.abs(diff);
  const future = diff < 0;
  const mins = Math.round(abs / 60000);
  if (mins < 1) return future ? "in seconds" : "just now";
  if (mins < 60) return future ? `in ${mins}m` : `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return future ? `in ${hours}h` : `${hours}h ago`;
  return future ? `in ${Math.round(hours / 24)}d` : `${Math.round(hours / 24)}d ago`;
}

const STYLES = `
:root{--bg:#0b0d12;--panel:#141821;--panel2:#1b2130;--line:#252d3d;--txt:#e8ecf4;--dim:#8b96ab;
--accent:#7c9cff;--ok:#3ddc97;--warn:#ffc857;--bad:#ff6b6b;--prog:#57b6ff;--mono:ui-monospace,SFMono-Regular,Menlo,monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--txt);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.banner{background:var(--panel2);border-bottom:1px solid var(--line);padding:9px 20px;font-size:12.5px;color:var(--dim)}
.banner strong{color:var(--ok)}.banner code{font-family:var(--mono);color:var(--accent);font-size:12px}
.banner .sep{margin:0 8px;opacity:.4}
.top{display:flex;justify-content:space-between;align-items:flex-end;gap:24px;padding:26px 24px 18px;border-bottom:1px solid var(--line);flex-wrap:wrap}
h1{margin:0;font-size:23px;letter-spacing:-.02em}
.sub{margin:5px 0 0;color:var(--dim);font-size:13px}
.kpis{display:flex;gap:10px}
.kpi{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:9px 16px;text-align:center;min-width:82px}
.kpi span{display:block;font-size:21px;font-weight:650;color:var(--accent)}
.kpi label{font-size:10.5px;text-transform:uppercase;letter-spacing:.08em;color:var(--dim)}
main{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.55fr);gap:20px;padding:20px 24px 40px;align-items:start}
@media(max-width:900px){main{grid-template-columns:1fr}}
h2{font-size:11.5px;text-transform:uppercase;letter-spacing:.1em;color:var(--dim);margin:22px 0 10px;font-weight:600}
.col>h2:first-child{margin-top:2px}
.agents{display:flex;flex-direction:column;gap:9px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:11px;padding:12px 13px}
.card header{display:flex;align-items:center;gap:11px}
.avatar{width:33px;height:33px;flex:0 0 33px;border-radius:9px;background:linear-gradient(135deg,#2b3550,#1b2130);
display:grid;place-items:center;font-size:11.5px;font-weight:700;color:var(--accent);letter-spacing:.03em}
.card h3{margin:0;font-size:14px;font-weight:600}
.role{margin:1px 0 0;font-size:12px;color:var(--dim)}
.card header .pill{margin-left:auto}
.meta{display:flex;gap:18px;margin:10px 0 0;padding-top:9px;border-top:1px solid var(--line)}
.meta div{display:flex;flex-direction:column;gap:2px}
.meta dt{font-size:10px;text-transform:uppercase;letter-spacing:.07em;color:var(--dim)}
.meta dd{margin:0;font-size:12px;color:#c3cbdb}
.meta code{font-family:var(--mono);font-size:11.5px;color:var(--accent)}
.pill{font-size:10.5px;font-weight:650;text-transform:uppercase;letter-spacing:.05em;padding:3px 8px;border-radius:99px;white-space:nowrap}
.pill-pending{background:rgba(255,200,87,.13);color:var(--warn)}
.pill-progress{background:rgba(87,182,255,.13);color:var(--prog)}
.pill-done{background:rgba(61,220,151,.13);color:var(--ok)}
.pill-blocked,.pill-escalated{background:rgba(255,107,107,.13);color:var(--bad)}
.pill-offline{background:rgba(139,150,171,.13);color:var(--dim)}
.channels{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px}
.channels li{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 11px;font-size:13px;display:flex;align-items:center;gap:7px}
.channels .hash{color:var(--dim)}
.channels small{margin-left:auto;color:var(--dim);font-size:11px}
.feed{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:7px;max-height:430px;overflow:auto}
.msg{background:var(--panel);border:1px solid var(--line);border-left:2px solid var(--line);border-radius:8px;padding:9px 11px}
.msg.is-handoff{border-left-color:var(--accent);background:linear-gradient(90deg,rgba(124,156,255,.06),var(--panel) 40%)}
.msg-head{display:flex;align-items:center;gap:8px;font-size:12px}
.msg-head strong{color:#cfd7e6}
.msg-head .type{font-size:9.5px;letter-spacing:.06em;color:var(--dim);border:1px solid var(--line);border-radius:4px;padding:1px 5px}
.msg-head time{margin-left:auto;color:var(--dim);font-size:11px}
.msg p{margin:5px 0 0;font-size:13px;color:#c3cbdb}
.handoff{display:flex;gap:14px;flex-wrap:wrap;margin-top:7px;padding-top:7px;border-top:1px dashed var(--line);font-size:11px;color:var(--dim)}
.handoff code{font-family:var(--mono);color:var(--accent)}
.board{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:11px;overflow:hidden;font-size:13px}
.board th{text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--dim);padding:9px 11px;border-bottom:1px solid var(--line);background:var(--panel2);font-weight:600}
.board td{padding:10px 11px;border-bottom:1px solid var(--line);vertical-align:top}
.board tr:last-child td{border-bottom:0}
.board .title{color:#dbe2ef;font-weight:500}
.board .reason{color:var(--bad);font-size:11.5px;margin-top:3px}
.board .lease{color:var(--dim);font-size:12px;white-space:nowrap;font-family:var(--mono)}
.hint{margin-top:14px;font-size:11.5px;color:var(--dim)}
.hint code{font-family:var(--mono);background:var(--panel2);border:1px solid var(--line);border-radius:5px;padding:3px 6px;color:var(--accent);font-size:11px}
footer{display:flex;justify-content:space-between;gap:16px;padding:14px 24px;border-top:1px solid var(--line);color:var(--dim);font-size:11.5px;flex-wrap:wrap}
`;
