document.addEventListener("DOMContentLoaded", () => {
    const burger = document.querySelector(".burger");
    const nav = document.getElementById("navigation");

    function setMenu(open) {
        nav.classList.toggle("open", open);
        burger.setAttribute("aria-expanded", String(open));
    }
    burger.addEventListener("click", () => {
        const open = !nav.classList.contains("open");
        if (open) document.querySelector(".consultant-fab.is-open")?.click();
        setMenu(open);
        if (open) nav.querySelector("a").focus({preventScroll: true});
    });
    document.addEventListener("click", event => {
        if (!burger.contains(event.target)) setMenu(false);
    });
    document.addEventListener("focusin", event => {
        if (!nav.contains(event.target) && !burger.contains(event.target)) setMenu(false);
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && nav.classList.contains("open")) {
            setMenu(false);
            burger.focus();
        }
    });
    matchMedia("(max-width: 1020px)").addEventListener("change", () => setMenu(false));
});
