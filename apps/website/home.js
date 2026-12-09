const topics = {
  repo: ["GitHub 开源", "InkyGo 的公开仓库地址待配置。"],
  docs: ["快速开始", "规划中的使用流程为：安装插件，打开来源文章，选择目标平台，然后检查生成的草稿。"]
};
const dialog = document.querySelector("dialog");
document.querySelectorAll("[data-topic]").forEach(button => {
  button.addEventListener("click", () => {
    const [title, body] = topics[button.dataset.topic];
    document.querySelector("#topic-title").textContent = title;
    document.querySelector("#topic-body").textContent = body;
    dialog.showModal();
  });
});
dialog.addEventListener("click", event => {
  if (event.target === dialog && !event.target.closest("h2,p,form")) {
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  }
});
const scene = document.querySelector(".illustration");
const status = document.querySelector("#demo-status");
const pupils = scene.querySelector(".pupils");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

scene.addEventListener("pointermove", event => {
  if (reducedMotion.matches || event.pointerType === "touch") return;
  const box = scene.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  pupils.style.transform = "translate(" + (x - 0.4) * 4 + "px," + (y - 0.2) * 3 + "px)";
});
scene.addEventListener("pointerleave", () => pupils.style.removeProperty("transform"));

function bindGesture(selector, state, duration) {
  const target = scene.querySelector(selector);
  let timer;
  function play() {
    clearTimeout(timer);
    target.classList.remove(state);
    target.getBoundingClientRect(); // Restart the gesture on a second tap.
    target.classList.add(state);
    timer = setTimeout(() => target.classList.remove(state), duration);
  }
  target.addEventListener("click", play);
  target.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!event.repeat) play();
  });
  return play;
}
const greet = bindGesture(".character", "greeting", 850);
bindGesture(".cat", "pet", 1100);

scene.querySelectorAll(".destination").forEach(card => {
  const route = scene.querySelector('[data-route="' + card.dataset.platform + '"]');
  const label = card.getAttribute("aria-label");
  let resetTimer;
  const highlight = () => route.classList.toggle("is-lit",
    card.matches(":hover,:focus-visible") || card.classList.contains("sending"));
  ["pointerenter", "pointerleave", "focus", "blur"].forEach(type => card.addEventListener(type, highlight));

  card.addEventListener("click", () => {
    clearTimeout(resetTimer);
    card.classList.add("sending");
    highlight();
    if (!reducedMotion.matches) {
      route.querySelector("animateMotion").beginElement();
      route.classList.add("sending");
    }
    greet();
    status.textContent = label;
    resetTimer = setTimeout(() => {
      card.classList.remove("sending");
      route.classList.remove("sending");
      highlight();
      status.textContent = label + "，演示完成";
    }, 850);
  });
  card.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!event.repeat) card.dispatchEvent(new MouseEvent("click", {bubbles:true}));
    }
  });
});

const masthead = document.querySelector("header");
const menuToggle = masthead.querySelector(".menu-toggle");
const navigation = document.getElementById(menuToggle.getAttribute("aria-controls"));
menuToggle.addEventListener("click", () => {
  const open = menuToggle.getAttribute("aria-expanded") === "false";
  menuToggle.setAttribute("aria-expanded", String(open));
  if (open) navigation.querySelector("a").focus({preventScroll:true});
});
document.addEventListener("click", event => {
  if (!menuToggle.contains(event.target)) menuToggle.setAttribute("aria-expanded", "false");
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && menuToggle.getAttribute("aria-expanded") === "true") {
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.focus({preventScroll:true});
  }
});
matchMedia("(max-width:750px)").addEventListener("change", () => menuToggle.setAttribute("aria-expanded", "false"));
const sectionLinks = Array.from(masthead.querySelectorAll('nav a[href^="#"]'));
const sections = sectionLinks.map(link => document.querySelector(link.hash));
const underline = masthead.querySelector(".nav-ink");
let stops = [];

function updateSectionNav() {
  if (!stops.length) return;
  let index = 0;
  while (index + 1 < stops.length && scrollY >= stops[index + 1].top - 1) index++;
  // Short sections near the footer can share the browser's last scroll position.
  const linkedIndex = sectionLinks.findIndex(link => link.hash === location.hash);
  if (linkedIndex >= 0 && stops[linkedIndex].top === stops[index].top) index = linkedIndex;
  const start = stops[index];
  const end = stops[index + 1] || start;
  const travel = Math.min(1, Math.max(0, (scrollY - start.top) / Math.max(1, end.top - start.top)));
  const active = travel >= .5 ? index + 1 : index;
  const progress = reducedMotion.matches ? Math.round(travel) : travel;
  underline.style.setProperty("--ink-offset", (start.offset + (end.offset - start.offset) * progress) + "px");
  masthead.classList.toggle("wide-underline", sectionLinks[active].textContent.trim().length > 2);
  sectionLinks.forEach((link, i) => {
    link.classList.toggle("active", i === active);
    if (i === active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
}
function measureSectionNav() {
  document.documentElement.style.setProperty("--masthead-height", masthead.offsetHeight + "px");
  const centers = sectionLinks.map(link => {
    const rect = link.getBoundingClientRect();
    return rect.left + rect.width / 2;
  });
  const lastTop = document.documentElement.scrollHeight - innerHeight;
  stops = sections.map((section, i) => ({
    top: Math.max(0, Math.min(lastTop, section.getBoundingClientRect().top + scrollY - masthead.offsetHeight)),
    offset: centers[i] - centers[0]
  }));
  updateSectionNav();
}
const navLayout = new ResizeObserver(measureSectionNav);
for (const element of [masthead, ...sectionLinks, document.body, ...sections]) navLayout.observe(element);
window.addEventListener("resize", measureSectionNav);
window.addEventListener("scroll", updateSectionNav, { passive: true });
window.addEventListener("hashchange", updateSectionNav);
reducedMotion.addEventListener("change", updateSectionNav);
measureSectionNav();

for (const button of document.querySelectorAll(".scene-demo")) {
  let resetTimer;
  button.addEventListener("click", () => {
    clearTimeout(resetTimer);
    button.classList.remove("playing");
    // Flush the idle pose so a second tap restarts the drawing.
    button.getBoundingClientRect();
    button.classList.add("playing");
    resetTimer = setTimeout(() => button.classList.remove("playing"), 1900);
  });
}
