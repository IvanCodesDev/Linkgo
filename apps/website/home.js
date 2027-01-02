const scene = document.querySelector(".illustration");
const status = document.querySelector("#demo-status");
const pupils = scene.querySelector(".pupils");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

if ("IntersectionObserver" in window) {
  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) entry.target.classList.toggle("offscreen", !entry.isIntersecting);
  });
  visibility.observe(scene);
  document.querySelectorAll(".scene-demo").forEach(button => visibility.observe(button));
}

let gazeFrame, pointer;
function movePupils() {
  gazeFrame = undefined;
  const box = scene.getBoundingClientRect();
  const x = (pointer.clientX - box.left) / box.width;
  const y = (pointer.clientY - box.top) / box.height;
  pupils.style.transform = "translate(" + (x - 0.4) * 4 + "px," + (y - 0.2) * 3 + "px)";
}
function resetPupils() {
  if (gazeFrame !== undefined) cancelAnimationFrame(gazeFrame);
  gazeFrame = pointer = undefined;
  pupils.style.removeProperty("transform");
}
scene.addEventListener("pointermove", event => {
  if (reducedMotion.matches || event.pointerType === "touch") return;
  pointer = event;
  gazeFrame ??= requestAnimationFrame(movePupils);
});
scene.addEventListener("pointerleave", resetPupils);
reducedMotion.addEventListener("change", resetPupils);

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
menuToggle.addEventListener("click", event => {
  const open = menuToggle.getAttribute("aria-expanded") === "false";
  menuToggle.setAttribute("aria-expanded", String(open));
  if (!open) return;
  navigation.querySelector(".menu-links").scrollTop = 0;
  if (event.detail === 0) {
    navigation.querySelector("a").focus({preventScroll:true});
  } else {
    menuToggle.blur();
  }
});
document.addEventListener("click", event => {
  if (menuToggle.contains(event.target)) return;
  if (navigation.contains(event.target) && !event.target.closest("a")) return;
  menuToggle.setAttribute("aria-expanded", "false");
});
document.addEventListener("focusin", event => {
  if (!navigation.contains(event.target) && !menuToggle.contains(event.target)) {
    menuToggle.setAttribute("aria-expanded", "false");
  }
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && menuToggle.getAttribute("aria-expanded") === "true") {
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.focus({preventScroll:true});
  }
});
const mobile = matchMedia("(max-width:750px)");
mobile.addEventListener("change", () => menuToggle.setAttribute("aria-expanded", "false"));

// Keep the desktop diagram and the no-script version fully expanded.
document.querySelectorAll(".platform-group").forEach((group, index) => {
  const heading = group.querySelector("h3");
  const label = heading.querySelector("img");
  const list = group.querySelector("ul");
  const toggle = document.createElement("button");
  toggle.type = "button";
  list.id = "platform-list-" + index;
  toggle.setAttribute("aria-controls", list.id);
  toggle.append(String(list.children.length));
  let expanded = index === 0;
  function updateVisibility() {
    list.hidden = mobile.matches && !expanded;
    toggle.setAttribute("aria-expanded", String(expanded));
  }
  function renderGroup() {
    updateVisibility();
    if (mobile.matches) {
      toggle.prepend(label);
      heading.replaceChildren(toggle);
    } else {
      heading.replaceChildren(label);
    }
  }
  toggle.addEventListener("click", () => {
    expanded = !expanded;
    updateVisibility();
  });
  mobile.addEventListener("change", renderGroup);
  renderGroup();
});
const sectionLinks = Array.from(masthead.querySelectorAll('nav a[href^="#"]'));
const sections = sectionLinks.map(link => document.querySelector(link.hash));
const underline = masthead.querySelector(".nav-ink");
let stops = [];
let currentSection = -1;

function updateSectionNav() {
  if (!stops.length) return;
  let index = 0;
  while (index + 1 < stops.length && scrollY >= stops[index + 1].top - 1) index++;
  // Short sections near the footer can share the browser's last scroll position.
  const linkedIndex = sectionLinks.findIndex(link => link.hash === location.hash);
  if (linkedIndex >= 0 && stops[linkedIndex].top === stops[index].top) index = linkedIndex;
  const start = stops[index];
  const end = stops[index + 1] || start;
  const distance = end.top - start.top;
  const travel = distance > 0 ? Math.min(1, Math.max(0, (scrollY - start.top) / distance)) : 0;
  const active = travel >= .5 ? index + 1 : index;
  const progress = reducedMotion.matches ? Math.round(travel) : travel;
  underline.style.setProperty("--ink-offset", (start.offset + (end.offset - start.offset) * progress) + "px");
  if (active === currentSection) return;
  currentSection = active;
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

const community = document.getElementById("community-dialog");
const communityButton = document.querySelector('[aria-controls="community-dialog"]');
const communityCode = community.querySelector("img");
const communityHint = community.querySelector("p");
const scanHint = communityHint.textContent;
communityCode.addEventListener("error", () => {
  communityCode.parentElement.hidden = true;
  communityHint.textContent = "二维码加载失败，请关闭后重试";
});
communityButton.addEventListener("click", () => {
  if (communityCode.parentElement.hidden) {
    communityCode.parentElement.hidden = false;
    communityCode.src = communityCode.getAttribute("src");
  }
  communityHint.textContent = communityCode.naturalWidth ? scanHint : "正在加载二维码…";
  community.showModal();
});
communityCode.addEventListener("load", () => {
  communityHint.textContent = scanHint;
});
community.addEventListener("click", event => {
  if (event.target === community) community.close();
});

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
