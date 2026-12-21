(() => {
  const entry = document.getElementById("tabEntry");
  const main = document.getElementById("mainApp");
  const nav = document.getElementById("bottomNav");
  if (!entry || !main || !nav) return;
  let queued = false;
  let wasVisible = false;
  function update() {
    queued = false;
    const visible = !entry.classList.contains("hidden") && entry.getClientRects().length > 0;
    if (visible && !wasVisible) main.scrollTop = 0;
    wasVisible = visible;
    const editing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "");
    const viewport = window.visualViewport?.height || window.innerHeight;
    const keyboard = document.body.classList.contains("keyboard-open") || viewport < window.innerHeight - 100;
    const fits = visible && !editing && !keyboard && main.scrollHeight <= main.clientHeight + 1;
    document.documentElement.classList.toggle("entry-screen-fits", fits);
  }
  function schedule() {
    if (!queued) { queued = true; requestAnimationFrame(update); }
  }
  const observer = new MutationObserver(schedule);
  observer.observe(entry, { attributes:true, subtree:true, attributeFilter:["class","style","hidden"] });
  observer.observe(nav, { attributes:true, attributeFilter:["class","style","hidden"] });
  observer.observe(document.body, { attributes:true, attributeFilter:["class"] });
  if (window.ResizeObserver) {
    const resize = new ResizeObserver(schedule);
    resize.observe(main); resize.observe(entry); resize.observe(nav);
  }
  window.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
  schedule();
})();
