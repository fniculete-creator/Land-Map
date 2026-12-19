// Ask Land: the chat panel over the list. Talks to /api/chat and opens the sites it
// names on the map. The button stays hidden unless the server says the chat is set up.
const $ = (id) => document.getElementById(id);
const EXAMPLES = [
  "How many approved SB 1123 sites have broken ground?",
  "Which submitted and approved sites have RA zoning?",
  "Cheapest land listings per SF with at least 7,500 SF",
  "Median $/SF of small lot homes sold in 90026 since 2025",
];
let history = [];
let busy = null; // AbortController while an answer is coming in

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Small, safe Markdown: text is escaped first, then bold, links, lists and tables.
function inline(s) {
  return esc(s)
    .replace(/\[([^\]]+)\]\(#((?:project|listing|sold|slo|ed1|comp):[\w-]+)\)/g, '<button type="button" class="chat-ref" data-ref="$2">$1</button>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}
function toHtml(md) {
  const lines = md.split("\n"), out = [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const item = /^\s*(?:[-*]|(\d+)\.)\s+/;
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    if (l.trim().startsWith("|") && /^[\s:|-]*-[\s:|-]*$/.test(lines[i + 1] || "")) {
      const head = cells(l), rows = [];
      for (i += 2; i < lines.length && lines[i].trim().startsWith("|"); i++) rows.push(cells(lines[i]));
      out.push(`<div class="chat-table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${
        rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    if (item.test(l)) {
      const tag = item.exec(l)[1] ? "ol" : "ul", items = [];
      for (; i < lines.length && item.test(lines[i]); i++) items.push(`<li>${inline(lines[i].replace(item, ""))}</li>`);
      out.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }
    const h = /^#{1,4}\s+(.*)/.exec(l);
    out.push(h ? `<p><strong>${inline(h[1])}</strong></p>` : `<p>${inline(l)}</p>`);
    i++;
  }
  return out.join("");
}

function bubble(cls, html = "") {
  const el = document.createElement("div");
  el.className = `chat-msg ${cls}`;
  el.innerHTML = html;
  $("chat-log").append(el);
  $("chat-log").scrollTop = $("chat-log").scrollHeight;
  return el;
}

function welcome() {
  history = [];
  $("chat-log").innerHTML = `<div class="chat-welcome"><p>Ask about the SB 1123 cases, listings, sold land, SLO, ED 1 and finished home comps on this site.</p>${
    EXAMPLES.map((q) => `<button type="button" class="chat-example">${esc(q)}</button>`).join("")}</div>`;
}

async function ask(question) {
  if (busy || !question.trim()) return;
  document.querySelector(".chat-welcome")?.remove();
  const mine = new AbortController();
  busy = mine;
  $("chat-send").textContent = "Stop";
  bubble("chat-user").textContent = question;
  const el = bubble("chat-bot", '<span class="chat-status">Reading the question</span>');
  const log = $("chat-log");
  let text = "", status = "", error = "", done = false;
  const draw = () => {
    const pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    el.innerHTML = toHtml(text) + (status ? `<span class="chat-status">${esc(status)}</span>` : "")
      + (error ? `<p class="chat-error">${esc(error)}</p>` : "");
    if (pinned) log.scrollTop = log.scrollHeight;
  };
  const take = (line) => {
    if (!line.trim()) return;
    const { t, d } = JSON.parse(line);
    if (t === "text") { text += d; status = ""; }
    else if (t === "status") status = d;
    else if (t === "error") { error = d; done = true; }
    else if (t === "done") done = true;
    draw();
  };
  try {
    const r = await fetch("api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, signal: mine.signal,
      body: JSON.stringify({ messages: [...history, { role: "user", content: question }] }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "The chat is not answering right now.");
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      const parts = (buf + value).split("\n");
      buf = parts.pop();
      parts.forEach(take);
    }
    take(buf);
    if (!done) error = "The answer stopped early. Try again.";
  } catch (e) {
    error = mine.signal.aborted ? "Stopped." : e.message;
  }
  status = "";
  if (busy !== mine) return; // New Chat was pressed
  draw();
  // Only whole answers go back as context, so a half answer is never built on.
  if (text && !error) history.push({ role: "user", content: question }, { role: "assistant", content: text });
  busy = null;
  $("chat-send").textContent = "Ask";
}

function toggle(open) {
  $("chat-panel").classList.toggle("hidden", !open);
  $("chat-btn").classList.toggle("active", open);
  if (open) $("chat-input").focus();
}

async function start() {
  const r = await fetch("api/chat").catch(() => null);
  if (!r || !r.ok || !(await r.json().catch(() => ({}))).enabled) return;
  welcome();
  $("chat-btn").addEventListener("click", () => toggle($("chat-panel").classList.contains("hidden")));
  $("chat-close").addEventListener("click", () => toggle(false));
  $("chat-new").addEventListener("click", () => {
    busy?.abort();
    busy = null;
    $("chat-send").textContent = "Ask";
    welcome();
    $("chat-input").focus();
  });
  const submit = () => {
    const q = $("chat-input").value;
    if (busy || !q.trim()) return;
    $("chat-input").value = "";
    ask(q);
  };
  $("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) busy.abort(); else submit();
  });
  $("chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
  $("chat-log").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b?.classList.contains("chat-example")) ask(b.textContent);
    if (b?.dataset.ref) {
      window.LandMap.openRecord(b.dataset.ref);
      if (window.innerWidth <= 860) toggle(false); // the panel covers the map on a phone
    }
  });
  $("chat-btn").classList.remove("hidden");
}
start();
