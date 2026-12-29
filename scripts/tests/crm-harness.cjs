const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

function harness() {
  let component;
  const context = vm.createContext({
    Vue: {createApp(config) { component = config; return {config:{compilerOptions:{}}, mount(){}}; }},
    document: {getElementById: () => null}, window: {}, URLSearchParams,
  });
  for (const file of ["crm/collections.js", "crm-app.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../../assets/js", file), "utf8"), context);
  }
  const state = component.data();
  state.$refs = {};
  for (const [key, fn] of Object.entries(component.methods)) state[key] = fn.bind(state);
  for (const [key, fn] of Object.entries(component.computed)) {
    if (typeof fn === "function") Object.defineProperty(state, key, {get:fn.bind(state)});
  }
  state.showModal = true;
  state.sectionUsesAutomationData = () => false;
  return state;
}

module.exports = harness;
