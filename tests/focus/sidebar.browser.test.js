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
  assert.deepEqual(await evaluate(`["standby","background","groupRow"].map(id=>chip(id).title)`), ["Standby","Background","Done"]);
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
  assert.equal(await evaluate("chip('groupRow').title"), "Working");
  assert.equal(await evaluate("line(groupRow).content"), "none");
  await update("group.ariaExpanded='true'; root.current.child.memoizedProps.outline.members[0].blockedOnThreadWait=true");
  await update("group.ariaExpanded='false'");
  assert.equal(await evaluate("chip('groupRow').title"), "Background");
  assert.equal(await evaluate("line(groupRow).content"), "none");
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

// Compare computed color(srgb ...) and rgb(...) in the same byte space.
function rgba(value) {
  const ctx = new OffscreenCanvas(1,1).getContext("2d");
  ctx.fillStyle = value;
  ctx.fillRect(0,0,1,1);
  return [...ctx.getImageData(0,0,1,1).data];
}

function contrast(dark, bg, fg) {
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.style.setProperty("--sidebar-foreground", fg);
  root.style.setProperty("--sidebar", bg);
  const idle = [...document.querySelectorAll("#historyRow :is(.text-start,.text-secondary-label,.text-icon-muted)")].map(e=>getComputedStyle(e));
  const amber = getComputedStyle(document.querySelector("#approval [data-t3dio-indicator]"));
  const done = getComputedStyle(document.querySelector('[data-t3dio-indicator="done"]'));
  function luminance(color) {
    const [r,g,b] = color.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
    return .2126*r + .7152*g + .0722*b + .05;
  }
  const ratio = (a,b) => Math.max(a/b,b/a);
  const surface = luminance(rgba(getComputedStyle(document.querySelector("aside")).backgroundColor));
  const chipRatio = s => ratio(luminance(rgba(s.backgroundColor)),luminance(rgba(s.color)));
  return {
    opaque: idle.every(s=>s.opacity==="1" && rgba(s.color)[3]===255) &&
      [amber,done].every(s=>rgba(s.backgroundColor)[3]===255),
    idle: Math.min(...idle.map(s=>ratio(surface,luminance(rgba(s.color))))),
    amber: chipRatio(amber), done: chipRatio(done), doneSurface: ratio(surface,luminance(rgba(done.backgroundColor))),
  };
}
