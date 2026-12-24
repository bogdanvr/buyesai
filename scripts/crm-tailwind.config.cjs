module.exports = {
  content: ["./crm/templates/**/*.html", "./assets/js/crm-app.js"],
  theme: {
    extend: {
      colors: {
        crm: {
          bg: "#101216", panel: "#171a20", panelSoft: "#242830", field: "#1d2128",
          border: "#30353e", text: "#e7e9ef", muted: "#a1a9b8",
          accent: "#ff9148", accentHover: "#ffa766", danger: "#ff828c", success: "#51d5a2",
        },
      },
      boxShadow: {panel: "0 8px 26px rgb(0 0 0 / .17)"},
    },
  },
};
