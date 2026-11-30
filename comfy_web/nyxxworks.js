// ComfyUI side of NyxxWorks: a way to open its page. NyxxWorks is a page of its own, served
// by ComfyUI at /nyxxworks/ui; it opens in a tab of its own, beside the graph.
import { app } from "../../scripts/app.js";

const PAGE = "/nyxxworks/ui";
const COMMAND = "nyxxworks.open";

function open() {
    // One tab, found again by its name, instead of a new one on every press.
    window.open(PAGE, "nyxxworks");
}

app.registerExtension({
    name: "NyxxWorks.Open",
    commands: [{ id: COMMAND, label: "Open NyxxWorks", icon: "pi pi-images", function: open }],
    // The menu of the newer frontend; an older one has no such menu and ignores this.
    menuCommands: [{ path: ["Extensions"], commands: [COMMAND] }],
    setup() {
        // The older frontend: a button at the end of its side menu.
        const menu = document.querySelector(".comfy-menu");
        if (!menu || menu.querySelector("#nyxxworks-open")) return;
        const button = document.createElement("button");
        button.id = "nyxxworks-open";
        button.textContent = "NyxxWorks";
        button.title = "Open NyxxWorks in a tab of its own";
        button.addEventListener("click", open);
        menu.append(button);
    },
});
