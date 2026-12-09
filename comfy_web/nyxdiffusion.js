// ComfyUI side of NyxDiffusion: the menu entry shows NyxDiffusion as a layer over the whole ComfyUI
// page, in the same tab. The layer is made on the first press and only hidden after that,
// never removed: the graph stays as it is under it, and NyxDiffusion keeps its own state while
// hidden. /nyxdiffusion/ui opened on its own is still a whole page.
import { app } from "../../scripts/app.js";

const PAGE = "/nyxdiffusion/ui?in=host";
const COMMAND = "nyxdiffusion.open";
// The page's own --canvas: the ground of the layer while the page loads.
const CANVAS = "hsl(222, 20%, 6%)";
// Above everything of ComfyUI, its dialogs and its menus included.
const LAYER_Z = 100000;

let layer = null;
let frame = null;
let shown = false;
let unkept = false;
let overflow = "";
let before = null; // what had the focus when the layer was shown

const scroller = () => document.scrollingElement || document.documentElement;

// The browser's own question on closing or reloading the tab, while a tool holds work.
function ask(event) {
    event.preventDefault();
    event.returnValue = "";
    return "";
}

function focusFrame() {
    frame.focus();
    try {
        frame.contentWindow.focus();
    } catch {
        // Same origin; nothing to do if it cannot take the focus yet.
    }
}

function make() {
    layer = document.createElement("div");
    layer.id = "nyxdiffusion-layer";
    // The size of the window, not of the room a scroll bar leaves: the page keeps one size
    // whether the layer is shown or hidden.
    layer.style.cssText = `position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:${LAYER_Z};background:${CANVAS};`;
    const loading = document.createElement("div");
    loading.textContent = "Loading NyxDiffusion…";
    loading.style.cssText =
        "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;color:var(--descrip-text, #999);";
    frame = document.createElement("iframe");
    frame.src = PAGE;
    frame.title = "NyxDiffusion";
    frame.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0;visibility:hidden;";
    frame.addEventListener("load", () => {
        loading.remove();
        frame.style.visibility = "";
        if (shown) focusFrame();
    });
    layer.append(loading, frame);
    document.body.append(layer);
}

function show() {
    if (!layer) make();
    if (shown) return;
    shown = true;
    before = document.activeElement;
    layer.style.visibility = "visible";
    layer.style.pointerEvents = "";
    layer.removeAttribute("inert");
    overflow = scroller().style.overflow;
    scroller().style.overflow = "hidden";
    focusFrame();
}

// Hidden, not taken out of the layout: the page keeps its size, so nothing in it is laid out
// anew and nothing jumps when it is shown again.
function hide() {
    if (!shown) return;
    shown = false;
    layer.style.visibility = "hidden";
    layer.style.pointerEvents = "none";
    layer.setAttribute("inert", "");
    scroller().style.overflow = overflow;
    // The keys go back to the graph: to what had the focus before, or to the graph's canvas
    // (the graph takes Delete and the like only while its canvas has the focus). A menu item
    // that opened the layer is gone by now.
    const graph = app.canvas && app.canvas.canvas;
    const back = before && before.isConnected && before !== document.body ? before : graph;
    if (back && typeof back.focus === "function") back.focus();
}

// While the layer is shown nothing of the page under it may hold the focus: the menu that opened
// the layer gives the focus back to its own button as it closes, and the graph's keys (Delete,
// Ctrl+Z) would then act on a graph nobody sees. The focus goes back into the layer.
document.addEventListener("focusin", (event) => {
    if (shown && layer && !layer.contains(event.target)) focusFrame();
});

window.addEventListener("message", (event) => {
    // Only the page in the layer is heard.
    if (!frame || event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
    const data = event.data || {};
    if (data.type === "NYXD_HIDE") hide();
    else if (data.type === "NYXD_STATE" && !!data.unkept !== unkept) {
        unkept = !!data.unkept;
        if (unkept) window.addEventListener("beforeunload", ask);
        else window.removeEventListener("beforeunload", ask);
    }
});

app.registerExtension({
    name: "NyxDiffusion.Open",
    commands: [{ id: COMMAND, label: "Open NyxDiffusion", icon: "pi pi-images", function: show }],
    // The menu of the newer frontend; an older one has no such menu and ignores this.
    menuCommands: [{ path: ["Extensions"], commands: [COMMAND] }],
    setup() {
        // The older frontend: a button at the end of its side menu.
        const menu = document.querySelector(".comfy-menu");
        if (!menu || menu.querySelector("#nyxdiffusion-open")) return;
        const button = document.createElement("button");
        button.id = "nyxdiffusion-open";
        button.textContent = "NyxDiffusion";
        button.title = "Open NyxDiffusion over this page";
        button.addEventListener("click", show);
        menu.append(button);
    },
});
