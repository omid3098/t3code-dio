const test = require("node:test");
const assert = require("node:assert/strict");
const { loadExtensionPage } = require("./browser-fixture.cjs");
const { source } = require("./runtime-fixture.cjs");

const row = (id, label, variant = "card", extra = "", title = "بررسی طرح Client") => `
  <li data-thread-item><div data-sidebar-row="local:${id}" data-testid="sidebar-row-${variant}" id="${id}"
      aria-label="${[title, label, "Library"].filter(Boolean).join(", ")}" class="${["Working", "Waiting"].includes(label) ? "opacity-70" : ""}" tabindex="0">
    <span data-slot="project-monogram">VA</span><span class="text-start" dir="auto">${title}</span>
    ${extra}<span class="relative flex h-6 shrink-0 items-center justify-end ${variant === "outline" ? "-ml-2.5 *:not-empty:ml-2.5" : "ml-auto"}"><span class="tabular-nums text-secondary-label">${!label || label === "4h" ? label :
      '<span><svg></svg>' + (variant === "outline" ? "" : label) +
      (label === "Working" && variant !== "outline" ? '<span aria-hidden="true">8m</span>' : "") + '</span>'}</span>
      <span class="actions"><button aria-expanded="false">Snooze</button><button>Settle</button></span>
    </span></div></li>`;

test("sidebar in the Chrome isolated world keeps status through hover, menu and group updates, then rolls back", async t => {
  const { cdp, evaluate, isolatedContext } = await loadExtensionPage(t, `<!doctype html><meta charset="utf-8">
    <style>
    body { font: 14px system-ui; margin:0 }
    aside { width:321px; background:var(--sidebar) }
    li { list-style:none; position:relative }
    li > [data-sidebar-row] { display:flex; position:relative; overflow:hidden; align-items:center; gap:8px; width:100%; height:32px; box-sizing:border-box }
    .text-start, .truncate { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
    .relative { display:flex; position:relative; flex:none }
    .actions, .menu { position:absolute; right:0; opacity:0 }
    li:hover .actions, li:hover .menu { opacity:1 }
    li:hover .tabular-nums, .opacity-70 { opacity:.7 }
    @layer utilities {
      [class~="-ml-2.5"] { margin-left:-10px }
      :is([class~="*:not-empty:ml-2.5"] > *):not(:empty) { margin-left:10px }
      [class~="-ml-2.5"] > .actions { margin-right:-8px }
      li:is(:hover,:focus-within,:has([aria-expanded="true"])) [class~="-ml-2.5"] > .actions { position:static; opacity:1 }
    }
    [data-testid="sidebar-row-outline"] { padding-inline:10px; gap:10px }
    ${source("sidebar.css")}
    </style>
    <aside data-sidebar>
      ${row("activeWork", "Working")}
      ${row("approval", "Approval", "outline")}
      ${row("inputRow", "Input", "slim")}
      ${row("guest", "Request", "folder")}
      ${row("action", "Needs you")}
      ${row("background", "Waiting", "card", '<span role="img" aria-label="2 subagents running">2</span>')}
      ${row("standby", "Waiting")}
      ${row("historyRow", "4h", "card", '<span class="text-secondary-label">No project</span><span class="text-icon-muted">Mini</span>')}
      <li><button data-sidebar-row="group:active:design" id="groupRow" aria-expanded="false">
        <span class="truncate">Design review</span><span class="tabular-nums"><span class="sr-only">Working</span></span>
      </button><button class="menu" data-sidebar-action-for="group:active:design">…</button></li>
      ${row("outlineDone", "Done", "outline", "", "Review the navigation component")}
      ${row("outlineBackground", "Waiting", "outline", '<span role="img" aria-label="2 subagents running">2</span>')}
      ${row("outlineWorking", "Working", "outline")}
      ${row("outlineStandby", "Waiting", "outline", "", "Index the release artifacts")}
      ${row("outlineIdle", "", "outline", "", "Previous mockups")}
    </aside>
    <script>
      const original = document.querySelector("aside").innerHTML;
      const root = {}, group = document.getElementById("groupRow");
      function tree(members) {
        const host = { stateNode: root };
        host.child = { return: host, memoizedProps: { outline: { members } } };
        return host;
      }
      const stale = tree([{ hasPendingApprovals:true }]);
      root.current = tree([{ runtime:{status:"running"} }, {
        id:"done", environmentId:"local", latestRun:{status:"completed",completedAt:"2026-01-02T00:00:00Z"}
      }]);
      stale.child.alternate = root.current.child;
      group.__reactFiber$test = { return:stale.child };
      localStorage.setItem("t3code:renderer-state:v8", JSON.stringify({ threadLastVisitedAtById:{"local:done":"2026-01-01T00:00:00Z"} }));
      const chip = id => document.getElementById(id).querySelector("[data-t3dio-indicator]");
      const line = row => getComputedStyle(row, "::after");
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.rgba = ${rgba.toString()};
      window.contrast = ${contrast.toString()};
    </script>`);
  const update = expression => evaluate(`(async()=>{${expression}; await settle()})()`);
  const hover = y => cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 45, y });
  await evaluate("settle()");
  assert.deepEqual(await evaluate(`["approval","inputRow","action","guest"].map(id=>{
    const badge=chip(id);
    return [badge.innerText,badge.title,badge.ariaLabel,badge.offsetHeight];
  })`), ["Approval","Input","Needs you","Request"].map(name => ["Needs you",name,name,20]));
  assert.equal(await evaluate(`[...document.querySelectorAll("[data-t3dio-indicator], [data-t3dio-indicator] *")]
    .every(e=>e.matches('[data-t3dio-ui="true"][data-t3focus-ui="true"][data-thread-find-ignore="true"]'))`), true);
  assert.deepEqual(await evaluate(`["standby","background"].map(id=>chip(id).title)`), ["Standby","Background"]);
  assert.deepEqual(await evaluate(`(()=>{
    const w = chip("groupRow");
    const pills = [...w.querySelectorAll("[data-t3dio-pill]")].map(p=>[p.dataset.t3dioPill, p.querySelector(".t3dio-pill-count")?.textContent]);
    return [w.dataset.t3dioIndicator, pills, w.title, w.querySelector(".t3dio-sr-only")?.textContent,
      groupRow.hasAttribute("aria-label"), groupRow.hasAttribute("title"), line(groupRow).content];
  })()`), ["group", [["done","1"],["running","1"]], "1 Done · 1 Working (2 threads)", "1 Done, 1 Working, 2 threads", false, false, "none"]);
  assert.match(await evaluate("standby.ariaLabel"), /, Standby, Library$/);
  assert.match(await evaluate("background.ariaLabel"), /, Background, Library$/);
  await update("background.querySelector('[role=img]').remove()");
  assert.equal(await evaluate("chip('background').title"), "Standby");
  await update(`background.insertAdjacentHTML("afterbegin", '<span role="img" aria-label="2 subagents running">2</span>')`);
  assert.equal(await evaluate("chip('activeWork').lastChild.innerText"), "8m");
  await t.test("only working threads sweep and the ring stays still", async () => {
    for (const [id, delay] of [["activeWork", "0s"], ["background", "-1.4s"]]) {
      assert.deepEqual(await evaluate(`(()=>{
        const row = document.getElementById("${id}"), badge = chip("${id}");
        const style = getComputedStyle(badge), title = getComputedStyle(row.querySelector(".text-start"));
        return [style.paddingLeft, style.color, style.backgroundColor, style.boxShadow, style.fontWeight,
          getComputedStyle(badge.firstChild).animationName, getComputedStyle(row).opacity, title.fontWeight, title.opacity];
      })()`), ["6px","rgb(15, 71, 132)","rgb(223, 237, 255)","rgb(146, 184, 226) 0px 0px 0px 1px inset",
        "550","none","1","500","0.9"], id);
      assert.deepEqual(await evaluate(`(()=>{
        const sweep = line(document.getElementById("${id}"));
        return [sweep.height, sweep.bottom, sweep.pointerEvents, sweep.animationDuration,
          sweep.animationIterationCount, sweep.animationDelay];
      })()`), ["2px","3px","none","5.6s","infinite",delay], id);
      assert.match(await evaluate(`line(document.getElementById("${id}")).backgroundImage`), /linear-gradient/);
      assert.deepEqual(await evaluate(`(()=>{
        const row = document.getElementById("${id}");
        const sweep = row.getAnimations({subtree:true}).find(a=>a.animationName===line(row).animationName);
        const { delay, duration } = sweep.effect.getComputedTiming();
        sweep.pause();
        return [0, .34, .68, .95].map(fraction=>{
          sweep.currentTime = delay + (1 + fraction) * duration;
          return Math.round(parseFloat(line(row).backgroundPositionX));
        });
      })()`), [100,50,0,0], id);
    }
    assert.deepEqual(await evaluate(`(()=>{
      const style = getComputedStyle(chip("standby"));
      return [line(standby).content, line(standby).animationName, style.paddingLeft, style.backgroundColor,
        style.boxShadow, style.fontWeight, style.color];
    })()`), ["none","none","0px","rgba(0, 0, 0, 0)","none","500","rgb(38, 78, 118)"]);
    await update("activeWork.querySelector('.tabular-nums').firstChild.childNodes[1].data='Done'");
    assert.equal(await evaluate("line(activeWork).content"), "none");
    await update("activeWork.querySelector('.tabular-nums').firstChild.childNodes[1].data='Working'");
  });
  await t.test("Idle text and solid priority chips retain contrast across themes", async () => {
    for (const [dark, bg, fg] of [[false,"#fafafa","#19191c"],[true,"#000","#f1f3f7"],
      [false,"#e4ecf2","#241524"],[true,"#212f3d","#fefaff"]]) {
      const result = await evaluate(`contrast(${dark},"${bg}","${fg}")`);
      assert.ok(result.opaque && result.idle >= 4.5 && result.amber >= 7 && result.done >= 4.5 &&
        result.doneSurface >= 3, JSON.stringify({ bg, ...result }));
    }
  });
  await cdp("Emulation.setEmulatedMedia", { features: [{name:"prefers-reduced-motion",value:"reduce"}] });
  await update("document.documentElement.classList.add('dark')");
  const staticSweep = ["none","none","rgba(126, 190, 255, 0.22)","2px"];
  assert.deepEqual(await evaluate(`[activeWork, background].map(row=>{
    const sweep = line(row);
    return [sweep.animationName, sweep.backgroundImage, sweep.backgroundColor, sweep.height];
  })`), [staticSweep, staticSweep]);
  assert.equal(await evaluate("line(standby).content"), "none");
  await cdp("Emulation.setEmulatedMedia", { features: [{name:"prefers-reduced-motion",value:"no-preference"}] });
  await hover(16);
  assert.equal(await evaluate("chip('activeWork').lastChild.offsetWidth"), 0);
  await update("document.querySelector('aside').style.width='285px'");
  const fits = id => evaluate(`(()=>{
    const r=document.getElementById("${id}"), badge=chip("${id}"), buttons=r.querySelector(".actions")||r.nextElementSibling;
    return badge.getBoundingClientRect().right<=buttons.getBoundingClientRect().left &&
      buttons.getBoundingClientRect().right<=r.getBoundingClientRect().right &&
      r.offsetHeight===32 && badge.offsetHeight===20 && badge.offsetWidth>0;
  })()`);
  await t.test("outline slots show icon-only statuses and fit beside their native actions", async () => {
    assert.deepEqual(await evaluate(`[outlineDone, outlineBackground, outlineWorking, outlineStandby, outlineIdle].map(row=>
      [row.dataset.t3dioStatus, chip(row.id)?.title ?? null, line(row).animationName])`), [
      ["done","Done","none"], ["background","Background","t3dio-sweep"], ["running","Working","t3dio-sweep"],
      ["standby","Standby","none"], ["idle",null,"none"],
    ]);
    assert.match(await evaluate("outlineBackground.ariaLabel"), /, Background, Library$/);
    assert.match(await evaluate("outlineStandby.ariaLabel"), /, Standby, Library$/);
    assert.equal(await evaluate("getComputedStyle(outlineIdle.querySelector('.tabular-nums')).marginLeft"), "0px");

    await hover(await evaluate("outlineDone.getBoundingClientRect().top + 8"));
    assert.ok(await fits("outlineDone"));
    assert.equal(await evaluate("chip('outlineDone').lastChild.offsetWidth"), 0);
    await hover(420);
    await update("outlineBackground.focus()");
    assert.ok(await fits("outlineBackground"));
    await update("outlineBackground.blur();outlineBackground.querySelector('button').ariaExpanded='true'");
    assert.ok(await fits("outlineBackground"));
    assert.equal(await evaluate(`getComputedStyle(outlineBackground.querySelector('.actions')).marginLeft`), "4px");
    await update("outlineBackground.querySelector('button').ariaExpanded='false'");
  });
  await hover(48);
  assert.ok(await fits("approval"));
  assert.equal(await evaluate("chip('approval').lastChild.offsetWidth"), 0);
  await hover(420);
  await update("approval.focus()");
  assert.ok(await fits("approval"));
  await update("approval.blur();approval.querySelector('button').ariaExpanded='true'");
  assert.ok(await fits("approval"));
  await update("approval.querySelector('button').ariaExpanded='false'");
  await hover(272);
  assert.ok(await fits("groupRow"));
  await update("group.ariaExpanded='true';group.querySelector('.tabular-nums').textContent='2'");
  assert.equal(await evaluate("chip('groupRow')"), null);
  await update(`localStorage.setItem("t3code:ui-state:v1",JSON.stringify({threadLastVisitedAtById:{"local:done":"2026-01-03T00:00:00Z"}}));group.ariaExpanded='false'`);
  assert.deepEqual(await evaluate(`(()=>{
    const w = chip("groupRow");
    const pills = [...w.querySelectorAll("[data-t3dio-pill]")].map(p=>[p.dataset.t3dioPill, p.textContent.trim()]);
    return [groupRow.dataset.t3dioStatus, w.dataset.t3dioIndicator, pills, w.title,
      w.querySelector(".t3dio-sr-only")?.textContent, line(groupRow).content];
  })()`), ["running", "group", [["running","1"]], "1 Working · 1 Idle (2 threads)", "1 Working, 1 Idle, 2 threads", "none"]);
  await update("group.ariaExpanded='true'; root.current.child.memoizedProps.outline.members[0].blockedOnThreadWait=true");
  await update("group.ariaExpanded='false'");
  assert.deepEqual(await evaluate(`(()=>{
    const w = chip("groupRow");
    const pills = [...w.querySelectorAll("[data-t3dio-pill]")].map(p=>[p.dataset.t3dioPill, p.textContent.trim()]);
    const iconMatch = w.querySelector('[data-t3dio-pill="background"] svg path')?.getAttribute("d") ===
      chip("background").querySelector("svg path")?.getAttribute("d");
    return [groupRow.dataset.t3dioStatus, w.dataset.t3dioIndicator, pills, iconMatch, w.title,
      w.querySelector(".t3dio-sr-only")?.textContent, line(groupRow).content];
  })()`), ["background", "group", [["background","1"]], true, "1 Background · 1 Idle (2 threads)", "1 Background, 1 Idle, 2 threads", "none"]);
  await hover(420);
  await update("historyRow.classList.add('bg-sidebar-row-selected')");
  assert.equal(await evaluate("getComputedStyle(historyRow.firstElementChild).opacity"), "1");
  await update(`historyRow.className="";group.querySelector('.tabular-nums').innerHTML='<span class="sr-only">Working</span>';
    background.querySelector('.relative').before(background.firstElementChild)`);
  await evaluate("T3DioSidebar.setEnabled(false)", isolatedContext);
  assert.equal(await evaluate("document.querySelector('aside').innerHTML===original"), true);
  assert.equal(await evaluate("line(activeWork).content"), "none");
  await evaluate("T3DioSidebar.setEnabled(true)", isolatedContext);
  assert.equal(await evaluate("chip('approval').title"), "Approval");
  assert.equal(await evaluate("chip('groupRow').dataset.t3dioIndicator"), "group");
});

test("mounted sidebar rows follow T3's live slot and preserve shelf metadata", async t => {
  const provider = (name, color) => `<span aria-hidden="true" class="pointer-events-none">
    <span class="isolate"><svg class="opacity-60"></svg><span aria-hidden="true" style="background:${color}">${name}</span></span></span>`;
  const { cdp, evaluate, isolatedContext } = await loadExtensionPage(t, `<!doctype html><meta charset="utf-8">
    <style>
      :root { --sidebar:#fff; --sidebar-foreground:#000 }
      .opacity-60 { opacity:.6 }
      .actions { position:absolute; opacity:0 }
      li:hover .actions { opacity:1 }
      .middle { display:flex }
      svg { width:14px; height:14px }
      ${source("sidebar.css")}
    </style>
    <aside data-sidebar>
      ${row("build", "Done")}
      ${row("syncRow", "4h")}
      ${row("moved", "Waiting")}
      ${row("violet", "4h", "card", provider("VA", "violet"))}
      ${row("amber", "4h", "card", provider("AN", "orange"))}
      <section data-sidebar-section="snoozed">${row("snoozeDone", "Done")}${row("snoozeWait", "Waiting")}</section>
      <section data-sidebar-section="settled">${row("archive", "Working")}</section>
      ${["settled","snoozed"].map(section => `<button id="${section}Group" data-sidebar-row="group:${section}:design"
        aria-expanded="false"><span class="tabular-nums">2</span></button>`).join("")}
    </aside>
    <script>
      window.rgba = ${rgba.toString()};
      const slot = row => row.querySelector(".tabular-nums");
      const chip = row => row.querySelector("[data-t3dio-indicator]");
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      function mount(row, props) {
        const host = {stateNode:{}};
        host.stateNode.current = host;
        host.child = {return:host, memoizedProps:props};
        row.__reactFiber$test = {return:host.child};
      }
      build.ariaLabel = "Build, Done, Atlas";
      build.querySelector(".text-start").textContent = "Build";
      localStorage.setItem("t3code:ui-state:v1",JSON.stringify({threadLastVisitedAtById:{"local:build":"2026-03-09"}}));
      mount(build, {variant:"card",thread:{id:"build",environmentId:"local",latestRun:{status:"completed",completedAt:"2026-03-10"}}});
      const working = {variant:"card", thread:{runtime:{status:"running"}}};
      mount(syncRow, working);
      slot(syncRow).textContent = "Pending";
      moved.querySelector(".text-start").append(moved.querySelector(".text-start").textContent);
      moved.insertAdjacentHTML("beforeend", '<div class="middle"><span class="tabular-nums truncate"></span><span>Branch</span></div>');
      moved.querySelector(".middle > span").append(slot(moved).firstChild);
      for (const row of [snoozeDone,snoozeWait]) {
        slot(row).innerHTML = "<svg></svg>4:41 PM";
        mount(row, working);
      }
      slot(archive).textContent = "2d";
      mount(archive, working);
      for (const row of [settledGroup,snoozedGroup]) mount(row, {outline:{members:[working.thread]}});
      const shelves = [snoozeDone,snoozeWait,archive,settledGroup,snoozedGroup];
      const originalShelves = shelves.map(row=>row.outerHTML);
      const originalMoved = moved.outerHTML;
    </script>`);
  const update = expression => evaluate(`(async()=>{${expression}; await settle()})()`);
  const hover = async id => cdp("Input.dispatchMouseEvent", { type:"mouseMoved", x:40,
    y:await evaluate(`${id}.getBoundingClientRect().top + 8`) });
  await evaluate("settle()");
  await t.test("clears Done immediately before the local visit flush", async () => {
    assert.equal(await evaluate("chip(build).title"), "Done");
    await update('slot(build).textContent="4h"; build.ariaLabel="Build, Atlas"');
    assert.equal(await evaluate("T3DioSidebarStatus(build)"), "done");
    assert.deepEqual(await evaluate("[build.dataset.t3dioStatus, !!chip(build), build.innerText.includes('4h')]"), ["idle",false,true]);
  });
  await t.test("preserves Pending sync text even with a running fiber", async () => {
    assert.deepEqual(await evaluate("[syncRow.hasAttribute('data-t3dio-status'), syncRow.innerText.includes('Pending')]"), [false,true]);
    await update('slot(syncRow).textContent=""; syncRow.ariaLabel="Sync, Pending, Atlas"; syncRow.querySelector(".text-start").textContent="Sync"');
    assert.equal(await evaluate("syncRow.hasAttribute('data-t3dio-status')"), false);
  });
  await t.test("snoozed and settled rows and groups retain their native content", async () => {
    assert.equal(await evaluate("shelves.every((row,i)=>row.outerHTML===originalShelves[i])"), true);
  });
  await t.test("Idle badges stay opaque and restore along with text on interaction", async () => {
    const style = id => evaluate(`(()=>{
      const stack=${id}.querySelector(".pointer-events-none");
      const glyph=getComputedStyle(stack.querySelector("svg")), badge=getComputedStyle(stack.querySelector(".isolate > span"));
      return [getComputedStyle(stack).opacity,getComputedStyle(stack).filter,glyph.opacity,glyph.filter,
        badge.backgroundColor,badge.color,rgba(getComputedStyle(${id}.querySelector(".text-start")).color),
        rgba(getComputedStyle(slot(${id})).color)];
    })()`);
    const gray = value => [value,value,value,255];
    const full = color => ["1","none","0.6","none",color,"rgb(0, 0, 0)",gray(0),gray(36)];
    const inactive = ["1","none","0.55","grayscale(1)","rgb(224, 230, 236)","rgb(57, 72, 88)"];
    assert.deepEqual(await style("violet"), [...inactive,gray(87),gray(92)]);
    await update('amber.parentElement.classList.add("isolate")');
    assert.deepEqual(await style("amber"), [...inactive,gray(77),gray(82)]);
    await hover("violet");
    assert.deepEqual(await style("violet"), full("rgb(238, 130, 238)"));
    await update('amber.focus()');
    assert.deepEqual(await style("amber"), full("rgb(255, 165, 0)"));
    await update('amber.blur(); amber.ariaCurrent="page"');
    assert.deepEqual(await style("amber"), full("rgb(255, 165, 0)"));
    await update('amber.removeAttribute("aria-current"); amber.classList.add("bg-sidebar-row-selected")');
    assert.deepEqual(await style("amber"), full("rgb(255, 165, 0)"));
  });
  await t.test("a moved time token keeps a single indicator in place through hover and rollback", async () => {
    await hover("moved");
    assert.deepEqual(await evaluate(`[moved.querySelectorAll("[data-t3dio-indicator]").length,
      moved.querySelector(".middle").innerText.includes("Standby"), moved.innerText.includes("Waiting"),
      getComputedStyle(moved.querySelector(".middle > span:last-child")).marginInlineStart,
      getComputedStyle(moved.querySelector(".actions")).opacity]`), [1,true,false,"0px","1"]);
    assert.match(await evaluate("moved.ariaLabel"), /, Standby, Library$/);
    await evaluate("T3DioSidebar.setEnabled(false)", isolatedContext);
    assert.equal(await evaluate('moved.outerHTML===originalMoved && moved.innerText.includes("Waiting")'), true);
    assert.equal(await evaluate("getComputedStyle(violet.querySelector('.isolate > span')).backgroundColor"), "rgb(238, 130, 238)");
  });
});

test("collapsed groups summarize mixed states across MV3 worlds, real widths, themes and zero-spin updates", async t => {
  const rtlTitle = "مقایسه دستیارهای میوز و دات";
  const groupItem = (id, {
    rowKey = `group:active:${id}`, expanded = false, icon = false,
    title = rtlTitle, dir = "rtl", pr = null, native = "5",
  } = {}) => `
    <li class="group-li">
      <button data-sidebar-row="${rowKey}" id="${id}" aria-expanded="${expanded}">
        <svg class="size-3 shrink-0" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l4 4-4 4"/></svg>
        ${icon ? '<svg class="size-4 shrink-0" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/></svg>' : ""}
        <span class="min-w-0 flex-1 truncate" dir="${dir}">${title}</span>
        ${pr ? `<span class="pr-badge tabular-nums"><svg class="size-3" viewBox="0 0 12 12" aria-hidden="true"></svg>${pr}</span>` : ""}
        <span class="tabular-nums">${native}</span>
      </button>
      <button class="menu" data-sidebar-action-for="${rowKey}" aria-expanded="false">…</button>
    </li>`;

  const { cdp, evaluate, isolatedContext } = await loadExtensionPage(t, `<!doctype html><meta charset="utf-8">
    <style>
      :root { --sidebar:#fafafa; --sidebar-foreground:#19191c }
      html.dark { --sidebar:#000; --sidebar-foreground:#f1f3f7 }
      body { font: 14px system-ui; margin:0 }
      aside { width:320px; padding-inline:8px; box-sizing:border-box; background:var(--sidebar) }
      ul { margin:0; padding:0 }
      li.group-li { list-style:none; position:relative; height:36px; padding-top:4px; box-sizing:border-box }
      li.group-li > button[data-sidebar-row^="group:"] {
        display:flex; align-items:center; gap:8px; width:100%; height:32px; box-sizing:border-box;
        border:0; margin:0; background:transparent; padding-inline:6px 10px;
        font:400 13px/1.2 system-ui; color:var(--sidebar-foreground); text-align:start;
      }
      .size-3 { width:12px; height:12px; flex:none }
      .size-4 { width:16px; height:16px; flex:none }
      .min-w-0 { min-width:0 }
      .flex-1 { flex:1 1 0% }
      .truncate { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
      .pr-badge { display:inline-flex; align-items:center; gap:2px; flex:none; padding:0 5px; height:18px; font-size:11px }
      .menu {
        position:absolute; top:8px; right:4px; width:24px; height:24px; box-sizing:border-box;
        padding:0; border:0; margin:0; display:inline-flex; align-items:center; justify-content:center;
        opacity:0; pointer-events:none;
      }
      li.group-li:is(:hover,:focus-within,:has([data-sidebar-action-for][aria-expanded="true"])) > .menu {
        opacity:1; pointer-events:auto;
      }
      @media (any-pointer: coarse) {
        li.group-li > button[data-sidebar-row^="group:"] { padding-inline-end:36px }
        li.group-li > .menu { opacity:1; pointer-events:auto }
      }
      ${source("sidebar.css")}
    </style>
    <aside data-sidebar>
      <ul>
        ${groupItem("mixDoneWork", { icon: true, native: "6" })}
        ${groupItem("mix3Buckets", { icon: true, native: "7" })}
        ${groupItem("mix4Plus", { icon: true, native: "9" })}
        ${groupItem("mix4PlusPr", { icon: true, pr: "2", native: "9" })}
        ${groupItem("mixFailedWork", { title: "Parser fixes", dir: "ltr", native: "4" })}
        ${groupItem("mixDoneStandbyIdle", { title: "Release prep", dir: "ltr", native: "6" })}
        ${groupItem("soloWorking", { title: "Solo working", dir: "ltr", native: "1" })}
        ${groupItem("soloBackground", { title: "Solo background", dir: "ltr", native: "1" })}
        ${groupItem("soloApproval", { title: "Solo approval", dir: "ltr", native: "1" })}
        ${groupItem("soloStandby", { title: "Solo standby", dir: "ltr", native: "1" })}
        ${groupItem("multiWorking", { title: "Batch work", dir: "ltr", native: "5" })}
        ${groupItem("multiDone", { title: "Ready notes", dir: "ltr", native: "3" })}
        ${groupItem("multiBackground", { title: "Worker pool", dir: "ltr", native: "2" })}
        ${groupItem("oneWorkingFourIdle", { title: "Mostly idle", dir: "ltr", native: "5" })}
        ${groupItem("twoStandbyThreeIdle", { title: "Waiting pool", dir: "ltr", native: "5" })}
        ${groupItem("multiLimited", { title: "Quota check", dir: "ltr", native: "2" })}
        ${groupItem("multiWoke", { title: "Reminder queue", dir: "ltr", native: "2" })}
        ${groupItem("allIdle", { title: "Archived notes", dir: "ltr", native: "5" })}
        ${groupItem("activeCollapsed", { title: "Open route group", dir: "ltr", native: "2" })}
        ${groupItem("expandedGroup", { expanded: true, title: "Expanded group", dir: "ltr", native: "2" })}
        ${groupItem("snoozedGroup", { rowKey: "group:snoozed:s1", title: "Snoozed group", dir: "ltr", native: "1" })}
        ${groupItem("settledGroup", { rowKey: "group:settled:s2", title: "Settled group", dir: "ltr", native: "1" })}
        ${groupItem("noFiberNative", { title: "Missing fiber native", dir: "ltr", native: '<span class="sr-only">Working</span>' })}
        ${groupItem("noFiberCount", { title: "Missing fiber count", dir: "ltr", native: "4" })}
        ${groupItem("malformedNative", { title: "Malformed native", dir: "ltr", native: '<span class="sr-only">Done</span>' })}
        ${groupItem("malformedCount", { title: "Malformed count", dir: "ltr", native: "3" })}
        ${groupItem("invalidSchemaCount", { title: "Invalid schema count", dir: "ltr", native: "3" })}
      </ul>
      <section data-sidebar-section="snoozed"><ul>
        ${groupItem("sectionSnoozed", { rowKey: "group:active:inSnoozed", title: "In snoozed shelf", dir: "ltr", native: "2" })}
      </ul></section>
      <section data-sidebar-section="settled"><ul>
        ${groupItem("sectionSettled", { rowKey: "group:active:inSettled", title: "In settled shelf", dir: "ltr", native: "2" })}
      </ul></section>
    </aside>
    <script>
      const original = document.querySelector("aside").innerHTML;
      const tApproval = i => ({ id: "a" + i, environmentId: "local", hasPendingApprovals: true });
      const tFailed = i => ({ id: "f" + i, environmentId: "local", runtime: { status: "failed" } });
      const tLimited = i => ({ id: "l" + i, environmentId: "local", runtime: { status: "failed", lastErrorClass: "usage_limit" } });
      const tDone = i => ({ id: "d" + i, environmentId: "local", lastVisitedAt: "2026-01-01T00:00:00Z",
        latestRun: { status: "completed", completedAt: "2026-01-02T00:00:00Z" } });
      const tWorking = i => ({ id: "w" + i, environmentId: "local", runtime: { status: "running" } });
      const tBackground = i => ({ id: "b" + i, environmentId: "local", runtime: { status: "running" }, blockedOnThreadWait: true });
      const tWoke = i => ({ id: "k" + i, environmentId: "local", wokeAt: "2026-01-02T00:00:00Z", lastVisitedAt: "2026-01-01T00:00:00Z" });
      const tStandby = i => ({ id: "s" + i, environmentId: "local", runtime: { status: "idle" } });
      const tIdle = i => ({ id: "i" + i, environmentId: "local", lastVisitedAt: "2026-01-03T00:00:00Z",
        latestRun: { status: "completed", completedAt: "2026-01-02T00:00:00Z" } });
      const secretDone = {
        id: "secret-thread-99", environmentId: "secret-env", title: "Secret Synthetic Title", error: "secret-stack",
        lastVisitedAt: "2026-01-01T00:00:00Z", snoozedUntil: "2025-12-31T00:00:00Z",
        latestRun: { status: "completed", completedAt: "2026-01-02T00:00:00Z" },
      };

      const fibers = {};
      function mount(id, members, extra = {}) {
        const row = document.getElementById(id);
        const outline = { collapsed: row.ariaExpanded === "false", active: false, ...extra, members };
        const host = { stateNode: {} };
        host.stateNode.current = host;
        host.child = { return: host, memoizedProps: { outline } };
        row.__reactFiber$test = { return: host.child };
        fibers[id] = outline;
      }

      const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i + 1));
      mount("mixDoneWork", [secretDone, tDone(2), ...repeat(4, tWorking)]);
      mount("mix3Buckets", [tApproval(1), ...repeat(2, tDone), ...repeat(4, tWorking)]);
      const fourPlusMembers = () => [tApproval(1), tFailed(1), ...repeat(2, tDone), ...repeat(3, tWorking), ...repeat(2, tIdle)];
      mount("mix4Plus", fourPlusMembers());
      mount("mix4PlusPr", fourPlusMembers());
      mount("mixFailedWork", [tFailed(1), ...repeat(3, tWorking)]);
      mount("mixDoneStandbyIdle", [tDone(1), ...repeat(2, tStandby), ...repeat(3, tIdle)]);
      mount("soloWorking", [tWorking(1)]);
      mount("soloBackground", [tBackground(1)]);
      mount("soloApproval", [tApproval(1)]);
      mount("soloStandby", [tStandby(1)]);
      mount("multiWorking", repeat(5, tWorking));
      mount("multiDone", repeat(3, tDone));
      mount("multiBackground", repeat(2, tBackground));
      mount("oneWorkingFourIdle", [tWorking(1), ...repeat(4, tIdle)]);
      mount("twoStandbyThreeIdle", [...repeat(2, tStandby), ...repeat(3, tIdle)]);
      mount("multiLimited", [tLimited(1), tIdle(1)]);
      mount("multiWoke", [tWoke(1), tIdle(1)]);
      mount("allIdle", repeat(5, tIdle));
      mount("activeCollapsed", [tDone(1), tWorking(1)], { collapsed: true, active: true });
      mount("expandedGroup", [tApproval(1), tFailed(1)], { collapsed: false });
      mount("snoozedGroup", [tApproval(1)]);
      mount("settledGroup", [tFailed(1)]);
      mount("sectionSnoozed", [tApproval(1), tWorking(1)]);
      mount("sectionSettled", [tFailed(1), tDone(1)]);

      for (const [id, payload] of [
        ["malformedNative", "{not-valid-json"],
        ["malformedCount", "{not-valid-json"],
        ["invalidSchemaCount", JSON.stringify({ total: 2, status: "bogus", counts: { bogus: 2, done: -1 }, leaves: { bogus: 2 } })],
      ]) {
        const el = document.getElementById(id);
        el.addEventListener("t3dio:request-sidebar-group", () => {
          el.dispatchEvent(new CustomEvent("t3dio:sidebar-group", { detail: payload }));
        });
      }

      const chip = id => document.getElementById(id).querySelector("[data-t3dio-indicator]");
      const line = row => getComputedStyle(row, "::after");
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const pillText = p => {
        const kids = [...p.children].filter(el => el.localName !== "svg");
        if (!kids.length) return p.textContent.trim();
        return kids.filter(el => getComputedStyle(el).display !== "none").map(el => el.textContent).join("");
      };
      const visiblePills = id => [...document.getElementById(id).querySelectorAll("[data-t3dio-pill]")]
        .filter(p => getComputedStyle(p).display !== "none" && p.offsetWidth > 0)
        .map(p => [p.dataset.t3dioPill, pillText(p)]);
      window.rgba = ${rgba.toString()};
      window.contrast = ${contrast.toString()};
    </script>`);

  const update = expression => evaluate(`(async()=>{${expression}; await settle()})()`);
  const unhover = () => cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 700, y: 10 });
  const hover = async id => {
    const y = await evaluate(`(() => {
      const el = document.getElementById("${id}");
      el.scrollIntoView({ block: "center" });
      const rect = el.getBoundingClientRect();
      return Math.round(rect.top + rect.height / 2);
    })()`);
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 40, y });
  };
  const checkFit = (id, { withMenu = false, hasPr = false } = {}) => evaluate(`(() => {
    const row = document.getElementById("${id}");
    const badge = row.querySelector('[data-t3dio-indicator="group"]');
    const menu = row.nextElementSibling;
    const pr = row.querySelector(".pr-badge");
    if (!badge) return { ok: false, reason: "missing-badge" };
    const r = row.getBoundingClientRect();
    const b = badge.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    const prRect = pr ? pr.getBoundingClientRect() : null;
    const ok =
      row.offsetHeight === 32 &&
      badge.offsetHeight === 20 &&
      badge.offsetWidth > 0 &&
      b.right <= r.right &&
      (!${withMenu} || (b.right <= m.left && m.right <= r.right)) &&
      (!${hasPr} || (pr && pr.offsetWidth > 0 && prRect.right <= b.left));
    return {
      ok, rowWidth: row.offsetWidth, rowHeight: row.offsetHeight,
      badgeWidth: badge.offsetWidth, badgeHeight: badge.offsetHeight,
      badgeRight: b.right, menuLeft: m.left, menuRight: m.right, rowRight: r.right,
      prRight: prRect?.right ?? null, badgeLeft: b.left, pills: visiblePills("${id}"),
    };
  })()`);

  await evaluate("settle()");

  await t.test("MV3 cross-world JSON bridge passes sanitized strings and degrades safely on missing or malformed payloads", async () => {
    assert.equal(await evaluate("typeof T3DioSidebarGroupSummary"), "function");
    assert.equal(await evaluate("typeof T3DioSidebarGroupSummary", isolatedContext), "undefined");
    assert.deepEqual(await evaluate(`[expandedGroup, snoozedGroup, settledGroup].map(r => T3DioSidebarGroupSummary(r))`), [null, null, null]);

    const bridge = await evaluate(`(() => {
      const row = document.getElementById("mixDoneWork");
      let detail, detailType;
      const onEvent = e => { detail = e.detail; detailType = typeof e.detail; };
      row.addEventListener("t3dio:sidebar-group", onEvent);
      row.dispatchEvent(new CustomEvent("t3dio:request-sidebar-group"));
      row.removeEventListener("t3dio:sidebar-group", onEvent);
      return { detail, detailType };
    })()`, isolatedContext);
    assert.equal(bridge.detailType, "string");
    assert.deepEqual(JSON.parse(bridge.detail), {
      total: 6, status: "done",
      counts: { done: 2, running: 4 },
      leaves: { done: 2, working: 4 },
    });
    for (const leaked of ["secret-thread-99", "secret-env", "Secret Synthetic Title", "secret-stack", "2026-", "lastVisitedAt", "snoozedUntil", "completedAt"]) {
      assert.equal(bridge.detail.includes(leaked), false, `bridge leaked ${leaked}`);
    }

    assert.deepEqual(await evaluate(`["noFiberNative", "malformedNative"].map(id => {
      const row = document.getElementById(id), badge = chip(id);
      return [row.dataset.t3dioStatus, badge?.dataset.t3dioIndicator ?? null, badge?.title ?? null, badge?.offsetWidth > 0];
    })`), [["running", "running", "Working", true], ["done", "done", "Done", true]]);

    assert.deepEqual(await evaluate(`["noFiberCount", "malformedCount", "invalidSchemaCount"].map(id => {
      const row = document.getElementById(id), slot = row.querySelector(":scope > span.tabular-nums:last-child");
      return [row.hasAttribute("data-t3dio-status"), chip(id), getComputedStyle(slot).display !== "none", slot.textContent];
    })`), [
      [false, null, true, "4"],
      [false, null, true, "3"],
      [false, null, true, "3"],
    ]);

    // Cross-field mismatched payload (counts vs leaves disagreement) must also degrade safely.
    await evaluate(`(() => {
      const row = document.getElementById("invalidSchemaCount");
      row.addEventListener("t3dio:request-sidebar-group", e => {
        e.stopImmediatePropagation();
        row.dispatchEvent(new CustomEvent("t3dio:sidebar-group", {
          detail: JSON.stringify({ total: 1, status: "connection", counts: { connection: 1 }, leaves: { idle: 1 } }),
        }));
      }, { once: true });
      row.setAttribute("aria-expanded", "true");
    })()`);
    await update('invalidSchemaCount.setAttribute("aria-expanded", "false")');
    assert.deepEqual(await evaluate('[invalidSchemaCount.hasAttribute("data-t3dio-status"), chip("invalidSchemaCount")]'), [false, null]);
  });

  await t.test("all cardinalities, mixes, pure-background, standby suppression, all-idle and boundaries render accurately", async () => {
    const inspect = id => evaluate(`(() => {
      const row = document.getElementById("${id}"), w = chip("${id}");
      return {
        status: row.dataset.t3dioStatus ?? null,
        indicator: w?.dataset.t3dioIndicator ?? null,
        buckets: w?.dataset.t3dioBuckets ?? null,
        total: w?.dataset.t3dioTotal ?? null,
        pills: visiblePills("${id}"),
        title: w?.title ?? null,
        sr: w?.querySelector(".t3dio-sr-only")?.textContent ?? null,
      };
    })()`);

    assert.deepEqual(await inspect("soloWorking"), {
      status: "running", indicator: "group", buckets: "1", total: "1",
      pills: [["running", "Working"]], title: "1 Working (1 thread)", sr: "1 Working, 1 thread",
    });
    assert.deepEqual(await inspect("soloBackground"), {
      status: "background", indicator: "group", buckets: "1", total: "1",
      pills: [["background", "Background"]], title: "1 Background (1 thread)", sr: "1 Background, 1 thread",
    });
    assert.deepEqual(await inspect("soloApproval"), {
      status: "attention", indicator: "group", buckets: "1", total: "1",
      pills: [["attention", "Needs you"]], title: "1 Approval (1 thread)", sr: "1 Approval, 1 thread",
    });
    assert.deepEqual(await inspect("soloStandby"), {
      status: "standby", indicator: "group", buckets: "1", total: "1",
      pills: [["standby", "Standby"]], title: "1 Standby (1 thread)", sr: "1 Standby, 1 thread",
    });
    assert.deepEqual(await evaluate(`["soloStandby","twoStandbyThreeIdle"].map(id => {
      const s = getComputedStyle(document.querySelector("#" + id + ' [data-t3dio-pill="standby"]'));
      return [s.paddingLeft, s.backgroundColor, s.boxShadow];
    })`), [
      ["0px", "rgba(0, 0, 0, 0)", "none"],
      ["0px", "rgba(0, 0, 0, 0)", "none"],
    ]);

    assert.deepEqual(await inspect("multiWorking"), {
      status: "running", indicator: "group", buckets: "1", total: "many",
      pills: [["running", "5"]], title: "5 Working (5 threads)", sr: "5 Working, 5 threads",
    });
    assert.deepEqual(await inspect("multiDone"), {
      status: "done", indicator: "group", buckets: "1", total: "many",
      pills: [["done", "3"]], title: "3 Done (3 threads)", sr: "3 Done, 3 threads",
    });
    assert.deepEqual(await inspect("multiBackground"), {
      status: "background", indicator: "group", buckets: "1", total: "many",
      pills: [["background", "2"]], title: "2 Background (2 threads)", sr: "2 Background, 2 threads",
    });
    assert.equal(await evaluate(`(() => {
      const bg = multiBackground.querySelector('[data-t3dio-pill="background"] svg path').getAttribute("d");
      const soloBg = soloBackground.querySelector('[data-t3dio-pill="background"] svg path').getAttribute("d");
      const run = multiWorking.querySelector('[data-t3dio-pill="running"] svg path').getAttribute("d");
      return bg === soloBg && bg !== run;
    })()`), true);

    assert.deepEqual(await inspect("oneWorkingFourIdle"), {
      status: "running", indicator: "group", buckets: "1", total: "many",
      pills: [["running", "1"]], title: "1 Working · 4 Idle (5 threads)", sr: "1 Working, 4 Idle, 5 threads",
    });
    assert.deepEqual(await inspect("twoStandbyThreeIdle"), {
      status: "standby", indicator: "group", buckets: "1", total: "many",
      pills: [["standby", "2"]], title: "2 Standby · 3 Idle (5 threads)", sr: "2 Standby, 3 Idle, 5 threads",
    });

    assert.deepEqual(await inspect("mixDoneWork"), {
      status: "done", indicator: "group", buckets: "2", total: "many",
      pills: [["done", "2"], ["running", "4"]],
      title: "2 Done · 4 Working (6 threads)", sr: "2 Done, 4 Working, 6 threads",
    });
    assert.deepEqual(await evaluate(`(() => {
      const w = chip("mixDoneWork"), p = w.querySelector("[data-t3dio-pill]");
      return [getComputedStyle(w).columnGap, getComputedStyle(p).borderRadius];
    })()`), ["3px", "6px"]);

    assert.deepEqual(await inspect("mixFailedWork"), {
      status: "failed", indicator: "group", buckets: "2", total: "many",
      pills: [["failed", "1"], ["running", "3"]],
      title: "1 Failed · 3 Working (4 threads)", sr: "1 Failed, 3 Working, 4 threads",
    });
    assert.equal(await evaluate(`getComputedStyle(mixFailedWork.querySelector("span.truncate")).fontWeight`), "650");

    assert.deepEqual(await inspect("mixDoneStandbyIdle"), {
      status: "done", indicator: "group", buckets: "1", total: "many",
      pills: [["done", "1"]],
      title: "1 Done · 2 Standby · 3 Idle (6 threads)", sr: "1 Done, 2 Standby, 3 Idle, 6 threads",
    });
    assert.equal(await evaluate(`mixDoneStandbyIdle.querySelector('[data-t3dio-pill="standby"]')`), null);

    assert.deepEqual(await inspect("mix3Buckets"), {
      status: "attention", indicator: "group", buckets: "3", total: "many",
      pills: [["attention", "1"], ["done", "2"], ["running", "4"]],
      title: "1 Approval · 2 Done · 4 Working (7 threads)", sr: "1 Approval, 2 Done, 4 Working, 7 threads",
    });
    assert.deepEqual(await inspect("mix4Plus"), {
      status: "attention", indicator: "group", buckets: "4+", total: "many",
      pills: [["attention", "1"], ["failed", "1"], ["overflow", "+5"]],
      title: "1 Approval · 1 Failed · 2 Done · 3 Working · 2 Idle (9 threads)",
      sr: "1 Approval, 1 Failed, 2 Done, 3 Working, 2 Idle, 9 threads",
    });

    assert.deepEqual(await inspect("activeCollapsed"), {
      status: "done", indicator: "group", buckets: "2", total: "many",
      pills: [["done", "1"], ["running", "1"]],
      title: "1 Done · 1 Working (2 threads)", sr: "1 Done, 1 Working, 2 threads",
    });

    assert.deepEqual(await evaluate(`["allIdle", "expandedGroup", "snoozedGroup", "settledGroup", "sectionSnoozed", "sectionSettled"].map(id => {
      const row = document.getElementById(id), slot = row.querySelector(":scope > span.tabular-nums:last-child");
      return [row.hasAttribute("data-t3dio-status"), chip(id), getComputedStyle(slot).display !== "none"];
    })`), Array(6).fill([false, null, true]));
    assert.equal(await evaluate(`allIdle.querySelector(":scope > span.tabular-nums:last-child").textContent`), "5");
  });

  await t.test("group pills stay opaque and satisfy WCAG contrast across all 4 themes", async () => {
    const pillKinds = ["attention", "done", "failed", "running", "limited", "woke", "overflow"];
    for (const [dark, bg, fg] of [
      [false, "#fafafa", "#19191c"], [true, "#000", "#f1f3f7"],
      [false, "#e4ecf2", "#241524"], [true, "#212f3d", "#fefaff"],
    ]) {
      const result = await evaluate(`contrast(${dark}, "${bg}", "${fg}", ${JSON.stringify(pillKinds)})`);
      for (const kind of pillKinds) {
        const entry = result[kind];
        assert.ok(entry.opaque, JSON.stringify({ bg, kind, ...entry }));
        const minText = kind === "attention" ? 7 : 4.5;
        assert.ok(entry.text >= minText, JSON.stringify({ bg, kind, minText, ...entry }));
        if (kind === "done") assert.ok(entry.surface >= 3, JSON.stringify({ bg, kind, ...entry }));
      }
    }
    await update(`document.documentElement.classList.remove("dark");
      document.documentElement.style.removeProperty("--sidebar");
      document.documentElement.style.removeProperty("--sidebar-foreground")`);
  });

  await t.test("responsive fit and coexistence hold across 320, 285, 256 and 208px in rest, hover, focus, menu and coarse states", async () => {
    const assertPlusVisible = async id => {
      assert.equal(await evaluate(`(() => {
        const plus = document.querySelector("#${id} .t3dio-pill-plus");
        return !!plus && getComputedStyle(plus).display !== "none" && plus.offsetWidth > 0;
      })()`), true);
    };
    const checkInteractions = async (id, { hasPr, restPills, activePills, expectPlus = false, expectRestPlus = false }) => {
      await unhover();
      const rest = await checkFit(id, { withMenu: false, hasPr });
      assert.ok(rest.ok, JSON.stringify({ state: "rest", id, ...rest }));
      assert.deepEqual(rest.pills, restPills);
      if (expectRestPlus) await assertPlusVisible(id);

      try {
        await hover(id);
        const hovered = await checkFit(id, { withMenu: true, hasPr });
        assert.ok(hovered.ok, JSON.stringify({ state: "hover", id, ...hovered }));
        assert.deepEqual(hovered.pills, activePills);
        if (expectPlus) await assertPlusVisible(id);
      } finally {
        await unhover();
      }

      try {
        await update(`document.getElementById("${id}").focus()`);
        const focused = await checkFit(id, { withMenu: true, hasPr });
        assert.ok(focused.ok, JSON.stringify({ state: "focus-within", id, ...focused }));
        assert.deepEqual(focused.pills, activePills);
      } finally {
        await update(`document.getElementById("${id}").blur()`);
      }

      try {
        await update(`document.getElementById("${id}").nextElementSibling.ariaExpanded = "true"`);
        const menuOpen = await checkFit(id, { withMenu: true, hasPr });
        assert.ok(menuOpen.ok, JSON.stringify({ state: "menu-open", id, ...menuOpen }));
        assert.deepEqual(menuOpen.pills, activePills);
      } finally {
        await update(`document.getElementById("${id}").nextElementSibling.ariaExpanded = "false"`);
      }

      try {
        await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await evaluate("settle()");
        assert.equal(await evaluate('matchMedia("(any-pointer: coarse)").matches'), true);
        const coarse = await checkFit(id, { withMenu: true, hasPr });
        assert.ok(coarse.ok, JSON.stringify({ state: "coarse", id, ...coarse }));
        assert.deepEqual(coarse.pills, activePills);
        assert.deepEqual(await evaluate(`(() => {
          const row = document.getElementById("${id}");
          return [getComputedStyle(row).paddingRight, getComputedStyle(chip("${id}")).marginRight];
        })()`), ["36px", "0px"]);
      } finally {
        await cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
        await evaluate("settle()");
      }
    };

    try {
      // 380px wide sidebar -> 364px button: wide desktops and coarse touch laptops keep Level 3 and solo labels
      await update('document.querySelector("aside").style.width = "380px"');
      assert.equal(await evaluate("mix4Plus.offsetWidth"), 364);
      await checkInteractions("mix4Plus", {
        hasPr: false,
        restPills: [["attention", "1"], ["failed", "1"], ["overflow", "+5"]],
        activePills: [["attention", "1"], ["failed", "1"], ["overflow", "+5"]],
      });
      await unhover();
      assert.deepEqual(await evaluate('visiblePills("mix4PlusPr")'), [["attention", "1"], ["failed", "1"], ["overflow", "+5"]]);
      await hover("mix4PlusPr");
      assert.deepEqual(await evaluate('visiblePills("mix4PlusPr")'), [["attention", "1"], ["failed", "1"], ["overflow", "+5"]]);
      assert.ok((await checkFit("mix4PlusPr", { withMenu: true, hasPr: true })).ok);
      await unhover();
      await update('soloWorking.insertAdjacentHTML("afterbegin", "")');
      await evaluate(`(() => {
        const pr = document.createElement("span");
        pr.className = "tabular-nums pr-badge";
        pr.dataset.testTempPr = "true";
        pr.textContent = "2";
        soloWorking.querySelector(":scope > [data-t3dio-indicator]").before(pr);
      })()`);
      try {
        await hover("soloWorking");
        assert.deepEqual(await evaluate('visiblePills("soloWorking")'), [["running", "Working"]]);
        await unhover();
        await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await evaluate("settle()");
        assert.deepEqual(await evaluate('visiblePills("soloWorking")'), [["running", "Working"]]);
        assert.deepEqual(await evaluate('visiblePills("mix3Buckets")'), [["attention", "1"], ["done", "2"], ["running", "4"]]);
      } finally {
        await cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
        await update('soloWorking.querySelector("[data-test-temp-pr]")?.remove()');
      }

      // 320px sidebar -> 304px button
      await update('document.querySelector("aside").style.width = "320px"');
      assert.equal(await evaluate("mix4Plus.offsetWidth"), 304);
      await hover("mix3Buckets");
      assert.deepEqual(await evaluate('visiblePills("mix3Buckets")'), [["attention", "1"], ["overflow", "+6"]]);
      assert.ok((await checkFit("mix3Buckets", { withMenu: true })).ok);
      await unhover();
      await checkInteractions("mix4Plus", {
        hasPr: false,
        restPills: [["attention", "1"], ["failed", "1"], ["overflow", "+5"]],
        activePills: [["attention", "1"], ["overflow", "+6"]],
      });
      await checkInteractions("mix4PlusPr", {
        hasPr: true,
        restPills: [["attention", "1"], ["overflow", "+6"]],
        activePills: [["attention", "1"], ["overflow", "+6"]],
      });

      // 285px sidebar -> 269px button
      await update('document.querySelector("aside").style.width = "285px"');
      assert.equal(await evaluate("mix4Plus.offsetWidth"), 269);
      assert.deepEqual(await evaluate('visiblePills("mix3Buckets")'), [["attention", "1"], ["overflow", "+6"]]);
      await checkInteractions("mix4Plus", {
        hasPr: false,
        restPills: [["attention", "1"], ["overflow", "+6"]],
        activePills: [["attention", "1"], ["overflow", "+6"]],
      });
      await checkInteractions("mix4PlusPr", {
        hasPr: true,
        restPills: [["attention", "1"], ["overflow", "+6"]],
        activePills: [["attention", "1"], ["overflow", "+6"]],
      });

      // 256px default sidebar -> 240px button
      await update('document.querySelector("aside").style.width = "256px"');
      assert.equal(await evaluate("mix4Plus.offsetWidth"), 240);
      assert.deepEqual(await evaluate('visiblePills("mix3Buckets")'), [["attention", "1"], ["overflow", "+6"]]);
      assert.deepEqual(await evaluate('visiblePills("mixDoneWork")'), [["done", "2"], ["running", "4"]]);
      assert.equal(await evaluate('getComputedStyle(chip("mixDoneWork")).columnGap'), "2px");
      await checkInteractions("mix4Plus", {
        hasPr: false,
        restPills: [["attention", "1"], ["overflow", "+6"]],
        activePills: [["attention", "1"], ["overflow", "+6"]],
      });
      await checkInteractions("mix4PlusPr", {
        hasPr: true,
        restPills: [["attention", "1"], ["overflow", "+6"]],
        activePills: [["attention", "1+"]],
        expectPlus: true,
      });

      // 208px min sidebar -> 192px button (< 195px scoping must keep group pills visible)
      await update('document.querySelector("aside").style.width = "208px"');
      assert.equal(await evaluate("mix4Plus.offsetWidth"), 192);
      const soloMin = await checkFit("soloWorking");
      assert.ok(soloMin.ok, JSON.stringify(soloMin));
      assert.deepEqual(soloMin.pills, [["running", ""]]);
      await checkInteractions("mix4Plus", {
        hasPr: false,
        restPills: [["attention", "1"], ["overflow", "+6"]],
        activePills: [["attention", "1+"]],
        expectPlus: true,
      });
      await checkInteractions("mix4PlusPr", {
        hasPr: true,
        restPills: [["attention", "1+"]],
        activePills: [["attention", "1+"]],
        expectPlus: true,
        expectRestPlus: true,
      });
    } finally {
      await unhover();
      await update('document.querySelector("aside").style.width = "320px"');
    }
  });

  await t.test("typography weights, accessibility, UI markers and static motion hold on all groups", async () => {
    assert.deepEqual(await evaluate(`["soloApproval", "mixFailedWork", "mixDoneWork", "multiWoke", "multiWorking", "multiBackground", "multiLimited", "twoStandbyThreeIdle"]
      .map(id => getComputedStyle(document.querySelector("#" + id + " span.truncate")).fontWeight)`), [
      "700", "650", "650", "650", "500", "500", "500", "400",
    ]);

    assert.equal(await evaluate(`[...document.querySelectorAll('button[data-sidebar-row^="group:"]')]
      .every(btn => !btn.hasAttribute("aria-label") && !btn.hasAttribute("title"))`), true);
    assert.equal(await evaluate(`[...document.querySelectorAll('[data-t3dio-indicator="group"]')]
      .every(w => !w.hasAttribute("role") && !w.hasAttribute("aria-label") && w.dir === "ltr" && w.title.length > 0)`), true);
    assert.equal(await evaluate(`[...document.querySelectorAll('[data-t3dio-indicator="group"] [data-t3dio-pill]')]
      .every(p => p.getAttribute("aria-hidden") === "true")`), true);
    assert.equal(await evaluate(`[...document.querySelectorAll("[data-t3dio-indicator], [data-t3dio-indicator] *")]
      .every(e => e.matches('[data-t3dio-ui="true"][data-t3focus-ui="true"][data-thread-find-ignore="true"]'))`), true);
    assert.equal(await evaluate(`[...document.querySelectorAll('button[data-sidebar-row^="group:"]')]
      .every(btn => line(btn).content === "none")`), true);
    assert.equal(await evaluate(`[...document.querySelectorAll('[data-t3dio-indicator="group"] svg')]
      .every(svg => getComputedStyle(svg).animationName === "none")`), true);
  });

  await t.test("unchanged collapsed groups cause zero MutationObserver spin and roll back byte-for-byte", async () => {
    const mutations = await evaluate(`(async () => {
      const targets = [mixDoneWork, mix3Buckets, mix4Plus];
      const log = [];
      const mo = new MutationObserver(records => {
        for (const record of records) {
          log.push({ id: record.target.id || record.target.closest?.("[id]")?.id || "", type: record.type, attr: record.attributeName });
        }
      });
      for (const row of targets) {
        mo.observe(row, { subtree: true, childList: true, attributes: true, characterData: true });
      }
      for (let i = 0; i < 3; i++) {
        for (const row of targets) {
          const probe = document.createElement("span");
          row.append(probe);
          probe.remove();
        }
        mo.takeRecords();
        await settle();
      }
      await new Promise(resolve => setTimeout(resolve, 1700));
      await settle();
      mo.disconnect();
      return log;
    })()`);
    assert.deepEqual(mutations, []);

    // Confirm a real member change still updates live via refresh, then restore before rollback.
    await update(`fibers.mixDoneWork.members.push(tFailed(99));
      const probe = document.createElement("span"); mixDoneWork.append(probe); probe.remove()`);
    assert.deepEqual(await evaluate('visiblePills("mixDoneWork")'), [["failed", "1"], ["done", "2"], ["running", "4"]]);
    await update(`fibers.mixDoneWork.members.pop();
      const probe = document.createElement("span"); mixDoneWork.append(probe); probe.remove()`);
    assert.deepEqual(await evaluate('visiblePills("mixDoneWork")'), [["done", "2"], ["running", "4"]]);

    await evaluate("T3DioSidebar.setEnabled(false)", isolatedContext);
    assert.equal(await evaluate('document.querySelector("aside").innerHTML === original'), true);
    await evaluate("T3DioSidebar.setEnabled(true)", isolatedContext);
    await evaluate("settle()");
    assert.deepEqual(await evaluate('visiblePills("mixDoneWork")'), [["done", "2"], ["running", "4"]]);
    assert.deepEqual(await evaluate('visiblePills("mix4Plus")'), [["attention", "1"], ["failed", "1"], ["overflow", "+5"]]);
  });
});

// Compare computed color(srgb ...) and rgb(...) in the same byte space.
function rgba(value) {
  const ctx = new OffscreenCanvas(1,1).getContext("2d");
  ctx.fillStyle = value;
  ctx.fillRect(0,0,1,1);
  return [...ctx.getImageData(0,0,1,1).data];
}

function contrast(dark, bg, fg, pills) {
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.style.setProperty("--sidebar-foreground", fg);
  root.style.setProperty("--sidebar", bg);
  function luminance(color) {
    const [r,g,b] = color.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
    return .2126*r + .7152*g + .0722*b + .05;
  }
  const ratio = (a,b) => Math.max(a/b,b/a);
  const surface = luminance(rgba(getComputedStyle(document.querySelector("aside")).backgroundColor));
  const chipRatio = s => ratio(luminance(rgba(s.backgroundColor)),luminance(rgba(s.color)));
  if (pills) {
    return Object.fromEntries(pills.map(kind => {
      const node = [...document.querySelectorAll(`[data-t3dio-pill="${kind}"]`)]
        .find(el => getComputedStyle(el).display !== "none");
      if (!node) throw new Error(`Missing visible pill: ${kind}`);
      const style = getComputedStyle(node);
      const fill = rgba(style.backgroundColor);
      const ink = rgba(style.color);
      return [kind, {
        opaque: fill[3] === 255 && ink[3] === 255,
        text: chipRatio(style),
        surface: ratio(surface, luminance(fill)),
      }];
    }));
  }
  const idle = [...document.querySelectorAll("#historyRow :is(.text-start,.text-secondary-label,.text-icon-muted)")].map(e=>getComputedStyle(e));
  const amber = getComputedStyle(document.querySelector("#approval [data-t3dio-indicator]"));
  const done = getComputedStyle(document.querySelector('[data-t3dio-indicator="done"]'));
  return {
    opaque: idle.every(s=>s.opacity==="1" && rgba(s.color)[3]===255) &&
      [amber,done].every(s=>rgba(s.backgroundColor)[3]===255),
    idle: Math.min(...idle.map(s=>ratio(surface,luminance(rgba(s.color))))),
    amber: chipRatio(amber), done: chipRatio(done), doneSurface: ratio(surface,luminance(rgba(done.backgroundColor))),
  };
}
