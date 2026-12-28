// Per-client Files section: folders, upload (chunked base64), preview/download/rename/move/delete.
// Gated on bootstrap.clientFilesEnabled. CSP: script-src 'self' — no inline handlers.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;

  const CHUNK = 512 * 1024;
  const MAX_FILE = 25 * 1024 * 1024; // matches CLIENT_FILE_MAX_BYTES; the server's limits.maxFileBytes wins when sent
  const EXT_ACCEPT = ".pdf,.docx,.xlsx,.pptx,.txt,.csv,.md,.png,.jpg,.jpeg,.gif,.webp";
  const ALLOWED = { __proto__: null, pdf: 1, docx: 1, xlsx: 1, pptx: 1, txt: 1, csv: 1, md: 1, png: 1, jpg: 1, jpeg: 1, gif: 1, webp: 1 };

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + " B";
    if (v < 1024 * 1024) return (Math.round(v / 102.4) / 10) + " KB";
    if (v < 1024 * 1024 * 1024) return (Math.round(v / (1024 * 102.4)) / 10) + " MB";
    return (Math.round(v / (1024 * 1024 * 102.4)) / 10) + " GB";
  }

  function extOf(name) {
    const m = /\.([A-Za-z0-9]{1,16})$/.exec(String(name || ""));
    return m ? m[1].toLowerCase() : "";
  }

  function bufToBase64(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  async function sha256Hex(buf) {
    const hash = await crypto.subtle.digest("SHA-256", buf);
    return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, "0")).join("");
  }

  function canEdit() {
    return !!(A.can && A.can("edit"));
  }
  function canDelete() {
    return !!(A.can && A.can("delete"));
  }

  async function loadFiles(clientId) {
    return A.api("GET", `/api/clients/${encodeURIComponent(clientId)}/files`);
  }

  function folderOptions(folders, selected) {
    const opts = [`<option value="">Root</option>`]
      .concat((folders || []).map(f =>
        `<option value="${esc(f.id)}"${String(f.id) === String(selected) ? " selected" : ""}>${esc(f.name)}</option>`
      ));
    return opts.join("");
  }

  const EXT_KIND = { __proto__: null, pdf: "pdf", docx: "doc", txt: "doc", md: "doc", xlsx: "sheet", csv: "sheet", pptx: "slides" };
  function extBadge(name) {
    const ext = extOf(name);
    const label = ext ? ext.toUpperCase() : "FILE";
    return `<span class="cf-ext is-${esc(EXT_KIND[ext] || "other")}" aria-hidden="true"><span class="cf-ext-lbl">${esc(label)}</span></span>`;
  }

  function openMoveDialog(file, folders, refresh) {
    const api = A.openDialog({
      title: "Move to folder",
      className: "modal-sm",
      body: `<p class="dlg-lead small muted">${esc(file.filename || "File")}</p>
        <label class="field"><span class="lbl">Folder</span>
          <select class="ui-select" data-cf-move-select aria-label="Move ${esc(file.filename || "file")} to folder">${folderOptions(folders, file.folderId)}</select>
        </label>`,
      footer: `<button type="button" class="btn" data-cf-move-confirm data-cf-move="${esc(file.id)}">Move</button>
        <button type="button" class="btn ghost" data-close>Cancel</button>`,
      onMount: (dlg, dlgApi) => {
        const confirm = dlg.querySelector("[data-cf-move-confirm]");
        if (!confirm) return;
        confirm.addEventListener("click", async () => {
          const sel = dlg.querySelector("[data-cf-move-select]");
          const val = sel ? sel.value : "";
          confirm.disabled = true;
          try {
            await A.api("PATCH", `/api/client-files/${encodeURIComponent(file.id)}`, { folderId: val || null });
            dlgApi.close();
            if (A.toast) A.toast("File moved.");
            if (refresh) await refresh();
          } catch (err) {
            confirm.disabled = false;
            if (A.toast) A.toast(A.ui && A.ui.errorText ? A.ui.errorText(err) : (err.message || "Could not move file."));
          }
        });
      }
    });
    return api;
  }

  function filesSectionHtml(data, client, opts) {
    const folders = (data && data.folders) || [];
    const files = (data && data.files) || [];
    const limits = (data && data.limits) || {};
    const folderFilter = opts && opts.folderId !== undefined ? opts.folderId : "";
    const editable = canEdit();
    const deletable = canDelete();
    const shown = files.filter(f => {
      if (folderFilter === "") return f.folderId == null || f.folderId === "";
      return String(f.folderId) === String(folderFilter);
    });

    const activeFolder = folderFilter ? folders.find(f => String(f.id) === String(folderFilter)) : null;
    const countOf = n => `${Number(n) || 0} ${Number(n) === 1 ? "file" : "files"}`;
    const folderChips = [
      `<button type="button" class="cf-folder-chip${folderFilter === "" ? " is-active" : ""}" data-cf-folder="" aria-pressed="${folderFilter === "" ? "true" : "false"}">${icon("folder")}<span class="cf-folder-name">Root</span> <span class="muted">${esc(countOf(files.filter(f => f.folderId == null || f.folderId === "").length))}</span></button>`,
      ...folders.map(f =>
        `<button type="button" class="cf-folder-chip${String(folderFilter) === String(f.id) ? " is-active" : ""}" data-cf-folder="${esc(f.id)}" aria-pressed="${String(folderFilter) === String(f.id) ? "true" : "false"}">${icon("folder")}<span class="cf-folder-name">${esc(f.name)}</span> <span class="muted">${esc(countOf(f.fileCount))}</span></button>`
      )
    ].join("");
    const folderMore = editable && activeFolder
      ? `<button type="button" class="icon-btn sm bare cf-folder-more" data-cf-folder-more="${esc(activeFolder.id)}" data-cf-folder-name="${esc(activeFolder.name)}" aria-haspopup="menu" aria-expanded="false" aria-label="Folder actions" title="Folder actions">${icon("more")}</button>`
      : "";

    const rows = shown.length
      ? shown.map(f => {
          const name = f.filename || "File";
          const acts = [
            `<button type="button" class="btn ghost sm" data-cf-preview="${esc(f.id)}" data-cf-name="${esc(name)}">${icon("doc")}Preview</button>`,
            `<a class="icon-btn sm bare" href="/api/client-files/${esc(f.id)}/download" aria-label="Download ${esc(name)}" title="Download ${esc(name)}" data-cf-download="${esc(f.id)}">${icon("download")}</a>`
          ];
          if (editable || deletable) {
            acts.push(`<button type="button" class="icon-btn sm bare cf-file-more" data-cf-more="${esc(f.id)}" data-cf-name="${esc(name)}" data-cf-folder-id="${esc(f.folderId == null ? "" : f.folderId)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${esc(name)}" title="More actions">${icon("more")}</button>`);
          }
          return `<tr class="cf-row" data-cf-file="${esc(f.id)}">
            <td class="cf-name" data-label="Name"><div class="cf-name-cell">${extBadge(name)}<span class="cf-filename">${esc(name)}</span></div></td>
            <td class="num cf-meta" data-label="Size">${esc(fmtBytes(f.size))}</td>
            <td class="cf-meta" data-label="Uploaded by">${f.uploadedByName ? `<span class="cf-by">${A.initials ? `<span class="avatar" aria-hidden="true">${esc(A.initials(f.uploadedByName))}</span>` : ""}${esc(f.uploadedByName)}</span>` : "Not recorded"}</td>
            <td class="cf-meta" data-label="Updated">${f.updatedAt ? esc(A.fmtDate ? A.fmtDate(String(f.updatedAt).slice(0, 10)) : String(f.updatedAt).slice(0, 10)) : "—"}</td>
            <td class="act-row cf-acts">${acts.join("")}</td>
          </tr>`;
        }).join("")
      : "";

    const emptyRow = !shown.length
      ? `<div class="cf-empty">${A.ui && A.ui.empty ? A.ui.empty("doc", "No files in this folder.", "Upload a file or choose another folder.") : `<p class="muted small">No files in this folder.</p>`}</div>`
      : "";

    const used = Number(limits.usedBytes) || 0;
    const maxTotal = Number(limits.maxTotalBytes) || (1024 * 1024 * 1024);

    return `<div class="client-files-card" data-client-files="${esc(client.id)}">
      <div class="card-h client-files-head">
        <div>
          <h2>Files</h2>
          <p class="small muted">${esc(fmtBytes(used))} of ${esc(fmtBytes(maxTotal))} used</p>
        </div>
        ${editable ? `<div class="actions client-files-acts"><button type="button" class="btn ghost sm" data-cf-new-folder>${icon("plus")}New folder</button></div>` : ""}
      </div>
      ${editable ? `<div class="cf-drop" data-cf-drop>${icon("upload")}
        <p><strong>Drop files here</strong> or <button type="button" class="link-btn" data-cf-upload>choose from your computer</button></p>
        <p class="small muted">${activeFolder ? `They go into ${esc(activeFolder.name)}. ` : ""}Up to ${esc(fmtBytes(MAX_FILE))} each.</p>
        <input type="file" class="sr-only" data-cf-file accept="${esc(EXT_ACCEPT)}" multiple tabindex="-1" aria-label="Choose files to upload"></div>` : ""}
      <div class="client-files-folders" role="toolbar" aria-label="Folders">
        <div class="cf-folder-row">${folderChips}${folderMore}</div>
      </div>
      <div class="cf-progress" data-cf-progress hidden>
        <div class="cf-progress-track" aria-hidden="true"><div class="cf-progress-bar" data-cf-progress-bar></div></div>
        <p class="small muted" data-cf-progress-text></p>
      </div>
      ${emptyRow || `<div class="table-wrap cf-table-wrap">
        <table class="client-files-table">
          <thead><tr><th scope="col">Name</th><th scope="col" class="num">Size</th><th scope="col">Uploaded by</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`}
    </div>`;
  }

  // Word preview: the server sends paragraphs as { type: h1|h2|p|li, runs: [{ text, bold, italic, href }] }.
  // Built with DOM nodes and textContent only; links are kept only when they are https.
  function renderDocBlocks(host, blocks) {
    let list = null;
    for (const block of blocks.slice(0, 2000)) {
      const type = block && block.type;
      let node;
      if (type === "li") {
        if (!list) { list = document.createElement("ul"); list.className = "doc-preview-list"; host.appendChild(list); }
        node = document.createElement("li");
        list.appendChild(node);
      } else {
        list = null;
        node = document.createElement(type === "h1" ? "h2" : type === "h2" ? "h3" : "p");
        node.className = type === "h1" ? "doc-preview-h1" : type === "h2" ? "doc-preview-h2" : "doc-preview-p";
        host.appendChild(node);
      }
      for (const run of (block && Array.isArray(block.runs) ? block.runs : [])) {
        const text = String((run && run.text) || "");
        let el;
        if (run && run.href && /^https:\/\//i.test(String(run.href))) {
          el = document.createElement("a");
          el.href = String(run.href);
          el.target = "_blank";
          el.rel = "noopener noreferrer";
        } else {
          el = document.createElement("span");
        }
        if (run && run.bold) el.style.fontWeight = "600";
        if (run && run.italic) el.style.fontStyle = "italic";
        el.textContent = text;
        node.appendChild(el);
      }
    }
    if (!host.childNodes.length) host.textContent = "This document has no text to preview.";
  }

  function openClientFilePreview(file) {
    const downloadHref = `/api/client-files/${encodeURIComponent(file.id)}/download`;
    const api = A.openDialog({
      title: file.filename || "File",
      className: "modal doc-preview-modal",
      body: `<div class="doc-preview-body" tabindex="-1"><p class="muted small">Loading preview…</p></div>`,
      footer: `<a class="btn" href="${esc(downloadHref)}">${icon("download")}Download</a>
        <button type="button" class="btn ghost" data-close>Close</button>`
    });
    const host = api.el.querySelector(".doc-preview-body");
    A.api("GET", `/api/client-files/${encodeURIComponent(file.id)}/preview`).then(preview => {
      if (!host.isConnected) return;
      host.textContent = "";
      if (preview && Array.isArray(preview.blocks)) {
        renderDocBlocks(host, preview.blocks);
      } else if (preview && preview.kind === "text") {
        const pre = document.createElement("pre");
        pre.className = "doc-preview-text";
        pre.textContent = String(preview.text || "");
        host.appendChild(pre);
      } else if (preview && preview.kind === "image" && preview.src && String(preview.src).startsWith("/api/client-files/")) {
        const img = document.createElement("img");
        img.src = preview.src;
        img.alt = file.filename || "Image";
        img.className = "doc-preview-image";
        host.appendChild(img);
      } else if (preview && preview.kind === "table" && Array.isArray(preview.sheets)) {
        for (const sheet of preview.sheets) {
          const h = document.createElement("h2");
          h.className = "doc-preview-h2";
          h.textContent = String(sheet.name || "Sheet");
          host.appendChild(h);
          const table = document.createElement("table");
          table.className = "doc-preview-table";
          for (const row of (sheet.rows || []).slice(0, 200)) {
            const tr = document.createElement("tr");
            for (const cell of (row || []).slice(0, 30)) {
              const td = document.createElement("td");
              td.textContent = String(cell ?? "");
              tr.appendChild(td);
            }
            table.appendChild(tr);
          }
          host.appendChild(table);
        }
      } else {
        const p = document.createElement("p");
        p.className = "muted small";
        p.textContent = "No preview for this file type. Download to open it.";
        host.appendChild(p);
      }
      host.focus();
    }).catch(err => {
      if (!host.isConnected) return;
      host.textContent = "";
      const p = document.createElement("p");
      p.className = "err-text small";
      p.textContent = A.ui && A.ui.errorText ? A.ui.errorText(err) : (err.message || "Preview failed.");
      host.appendChild(p);
    });
  }

  async function uploadFiles(clientId, folderId, fileList, onProgress) {
    const list = [...fileList];
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      const ext = extOf(file.name);
      if (!ALLOWED[ext]) throw new Error(`"${file.name}" is not an allowed type.`);
      if (file.size < 1 || file.size > MAX_FILE) throw new Error(`"${file.name}" is over the ${fmtBytes(MAX_FILE)} limit for one file.`);
      if (onProgress) onProgress(`Reading ${file.name}…`, (i / list.length) * 100);
      const buf = await file.arrayBuffer();
      const hash = await sha256Hex(buf);
      const start = await A.api("POST", `/api/clients/${encodeURIComponent(clientId)}/files`, {
        filename: file.name,
        size: file.size,
        ...(folderId ? { folderId } : {})
      });
      const chunkCount = start.chunkCount;
      const chunkSize = start.chunkSize || CHUNK;
      const bytes = new Uint8Array(buf);
      for (let seq = 0; seq < chunkCount; seq++) {
        const slice = bytes.subarray(seq * chunkSize, Math.min(bytes.length, (seq + 1) * chunkSize));
        const pct = ((i + (seq + 1) / chunkCount) / list.length) * 100;
        if (onProgress) onProgress(`Uploading ${file.name} (${seq + 1}/${chunkCount})…`, pct);
        await A.api("PUT", `/api/client-files/${encodeURIComponent(start.fileId)}/chunks/${seq}`, {
          data: bufToBase64(slice)
        });
      }
      if (onProgress) onProgress(`Finishing ${file.name}…`, ((i + 1) / list.length) * 100);
      await A.api("POST", `/api/client-files/${encodeURIComponent(start.fileId)}/complete`, { sha256: hash });
    }
  }

  function bindClientFiles(root, client, refresh, opts) {
    if (!root) return;
    let folderId = "";
    const progress = () => root.querySelector("[data-cf-progress]");

    const setProgress = (text, bad, pct) => {
      const p = progress();
      if (!p) return;
      const textEl = p.querySelector("[data-cf-progress-text]");
      const bar = p.querySelector("[data-cf-progress-bar]");
      if (!text) {
        p.hidden = true;
        if (textEl) textEl.textContent = "";
        if (bar) bar.style.width = "0%";
        p.classList.remove("is-err");
        return;
      }
      p.hidden = false;
      if (textEl) textEl.textContent = text;
      if (bar && typeof pct === "number") bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      p.classList.toggle("is-err", !!bad);
      if (textEl) textEl.classList.toggle("err-text", !!bad);
    };

    const rebindAfter = async (nextFolderId) => {
      const data = await loadFiles(client.id);
      const nextOpts = Object.assign({}, opts || {}, { folderId: nextFolderId });
      root.outerHTML = filesSectionHtml(data, client, nextOpts);
      const next = document.querySelector(`[data-client-files="${CSS.escape(String(client.id))}"]`);
      bindClientFiles(next, client, refresh, opts);
      if (next) {
        const active = next.querySelector(".cf-folder-chip.is-active");
        folderId = active ? (active.getAttribute("data-cf-folder") || "") : "";
      }
    };

    // Capture current folder from active chip
    const activeChip = root.querySelector(".cf-folder-chip.is-active");
    if (activeChip) folderId = activeChip.getAttribute("data-cf-folder") || "";

    root.addEventListener("click", async e => {
      const folderMore = e.target.closest("[data-cf-folder-more]");
      if (folderMore && root.contains(folderMore) && A.ui.menu) {
        e.preventDefault();
        e.stopPropagation();
        const id = folderMore.getAttribute("data-cf-folder-more");
        const fname = folderMore.getAttribute("data-cf-folder-name") || "folder";
        A.ui.menu(folderMore, [
          {
            label: "Rename folder",
            icon: "edit",
            attrs: { "data-cf-rename-folder": id },
            onSelect: async () => {
              const name = await A.prompt({ title: "Rename folder", label: "Folder name", value: fname, confirmLabel: "Rename", max: 120 });
              if (name == null) return;
              try {
                await A.api("PATCH", `/api/client-folders/${encodeURIComponent(id)}`, { name });
                if (A.toast) A.toast("Folder renamed.");
                if (refresh) await refresh();
              } catch (err) {
                if (A.toast) A.toast(A.ui && A.ui.errorText ? A.ui.errorText(err) : (err.message || "Could not rename folder."));
              }
            }
          },
          {
            label: "Delete folder",
            icon: "trash",
            danger: true,
            attrs: { "data-cf-delete-folder": id },
            onSelect: () => {
              A.confirm({
                title: "Delete folder?",
                message: "Delete this folder? It must be empty.",
                onConfirm: async () => {
                  try {
                    await A.api("DELETE", `/api/client-folders/${encodeURIComponent(id)}`);
                    folderId = "";
                    if (A.toast) A.toast("Folder deleted.");
                    if (refresh) await refresh();
                  } catch (err) {
                    if (A.toast) A.toast(A.ui && A.ui.errorText ? A.ui.errorText(err) : (err.message || "Could not delete folder."));
                  }
                }
              });
            }
          }
        ]);
        return;
      }

      const fileMore = e.target.closest("[data-cf-more]");
      if (fileMore && root.contains(fileMore) && A.ui.menu) {
        e.preventDefault();
        e.stopPropagation();
        const id = fileMore.getAttribute("data-cf-more");
        const name = fileMore.getAttribute("data-cf-name") || "this file";
        const curFolder = fileMore.getAttribute("data-cf-folder-id") || "";
        const items = [];
        if (canEdit()) {
          items.push({
            label: "Rename",
            icon: "edit",
            attrs: { "data-cf-rename": id, "data-cf-name": name },
            onSelect: async () => {
              const next = await A.prompt({ title: "Rename file", label: "File name", value: name, confirmLabel: "Rename", max: 200 });
              if (next == null) return;
              try {
                await A.api("PATCH", `/api/client-files/${encodeURIComponent(id)}`, { filename: next });
                if (A.toast) A.toast("File renamed.");
                if (refresh) await refresh();
              } catch (err) {
                if (A.toast) A.toast(A.ui && A.ui.errorText ? A.ui.errorText(err) : (err.message || "Could not rename file."));
              }
            }
          });
          items.push({
            label: "Move to folder…",
            icon: "move",
            attrs: { "data-cf-move": id },
            onSelect: async () => {
              let folders = [];
              try {
                const data = await loadFiles(client.id);
                folders = (data && data.folders) || [];
              } catch (_) { /* use empty */ }
              openMoveDialog({ id, filename: name, folderId: curFolder || null }, folders, refresh);
            }
          });
        }
        if (canEdit() || canDelete()) {
          items.push({
            label: "Delete",
            icon: "trash",
            danger: true,
            attrs: { "data-cf-delete": id, "data-cf-name": name },
            onSelect: () => {
              A.confirm({
                title: "Delete file?",
                message: `Delete <strong>${esc(name)}</strong>?`,
                onConfirm: async () => {
                  try {
                    await A.api("DELETE", `/api/client-files/${encodeURIComponent(id)}`);
                    if (A.toast) A.toast("File deleted.");
                    if (refresh) await refresh();
                  } catch (err) {
                    if (A.toast) A.toast(A.ui && A.ui.errorText ? A.ui.errorText(err) : (err.message || "Could not delete file."));
                  }
                }
              });
            }
          });
        }
        if (items.length) A.ui.menu(fileMore, items);
        return;
      }

      const t = e.target.closest("[data-cf-folder], [data-cf-new-folder], [data-cf-upload], [data-cf-preview], [data-cf-rename], [data-cf-delete], [data-cf-rename-folder], [data-cf-delete-folder]");
      if (!t || !root.contains(t)) return;

      if (t.hasAttribute("data-cf-folder")) {
        folderId = t.getAttribute("data-cf-folder") || "";
        await rebindAfter(folderId);
        return;
      }

      if (t.hasAttribute("data-cf-upload")) {
        const input = root.querySelector("[data-cf-file]");
        if (input) input.click();
        return;
      }

      if (t.hasAttribute("data-cf-new-folder")) {
        const name = await A.prompt({ title: "New folder", label: "Folder name", confirmLabel: "Create", max: 120 });
        if (name == null) return;
        try {
          await A.api("POST", `/api/clients/${encodeURIComponent(client.id)}/folders`, { name });
          if (A.toast) A.toast("Folder created.");
          if (refresh) await refresh();
        } catch (err) {
          if (A.toast) A.toast(A.ui && A.ui.errorText ? A.ui.errorText(err) : (err.message || "Could not create folder."));
        }
        return;
      }

      if (t.hasAttribute("data-cf-preview")) {
        openClientFilePreview({ id: t.getAttribute("data-cf-preview"), filename: t.getAttribute("data-cf-name") || "File" });
        return;
      }

      // Rename/delete still work if menuitem somehow bubbles with these attrs (tests / fallback)
      if (t.hasAttribute("data-cf-rename")) {
        const id = t.getAttribute("data-cf-rename");
        const cur = t.getAttribute("data-cf-name") || "";
        const name = await A.prompt({ title: "Rename file", label: "File name", value: cur, confirmLabel: "Rename", max: 200 });
        if (name == null) return;
        try {
          await A.api("PATCH", `/api/client-files/${encodeURIComponent(id)}`, { filename: name });
          if (A.toast) A.toast("File renamed.");
          if (refresh) await refresh();
        } catch (err) {
          if (A.toast) A.toast(A.ui && A.ui.errorText ? A.ui.errorText(err) : (err.message || "Could not rename file."));
        }
        return;
      }

      if (t.hasAttribute("data-cf-delete")) {
        const id = t.getAttribute("data-cf-delete");
        const name = t.getAttribute("data-cf-name") || "this file";
        A.confirm({
          title: "Delete file?",
          message: `Delete <strong>${esc(name)}</strong>?`,
          onConfirm: async () => {
            try {
              await A.api("DELETE", `/api/client-files/${encodeURIComponent(id)}`);
              if (A.toast) A.toast("File deleted.");
              if (refresh) await refresh();
            } catch (err) {
              if (A.toast) A.toast(A.ui && A.ui.errorText ? A.ui.errorText(err) : (err.message || "Could not delete file."));
            }
          }
        });
      }
    });

    let sending = false;
    const sendFiles = async files => {
      if (sending || !files.length) return;
      sending = true;
      try {
        await uploadFiles(client.id, folderId || null, files, (msg, pct) => setProgress(msg, false, pct));
        setProgress("");
        if (A.toast) A.toast("Upload complete.");
        if (refresh) await refresh();
      } catch (err) {
        setProgress(err.message || "Upload failed.", true, 100);
      }
      sending = false;
    };

    root.addEventListener("change", async e => {
      const input = e.target.closest("[data-cf-file]");
      if (!input || !root.contains(input) || !input.files || !input.files.length) return;
      // Copy before clearing: resetting input.value empties the live FileList in browsers.
      const files = [...input.files];
      input.value = "";
      await sendFiles(files);
    });

    const drop = root.querySelector("[data-cf-drop]");
    if (drop) {
      const hasFiles = e => !!e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files");
      drop.addEventListener("dragover", e => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        drop.classList.add("is-over");
      });
      drop.addEventListener("dragleave", e => { if (!drop.contains(e.relatedTarget)) drop.classList.remove("is-over"); });
      drop.addEventListener("drop", e => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        drop.classList.remove("is-over");
        sendFiles([...e.dataTransfer.files]);
      });
    }
  }

  A.clientFiles = {
    enabled: () => !!(A.db && A.db.clientFilesEnabled),
    loadFiles,
    filesSectionHtml,
    bindClientFiles,
    openClientFilePreview,
    uploadFiles
  };
})();
