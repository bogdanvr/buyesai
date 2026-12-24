const assert = require("node:assert/strict");
const test = require("node:test");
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
  for (const [key, fn] of Object.entries(component.methods)) state[key] = fn.bind(state);
  for (const [key, fn] of Object.entries(component.computed)) {
    if (typeof fn === "function") Object.defineProperty(state, key, {get:fn.bind(state)});
  }
  state.showModal = true;
  state.sectionUsesAutomationData = () => false;
  return state;
}

test("failed child can be retried without posting the deal twice", async () => {
  const app = harness();
  app.activeSection = "deals";
  let primary = 0, child = 0;
  app.savePrimary = async () => { primary++; return {id: 17}; };
  app.hasPendingDealTaskDraft = () => true;
  app.dealTaskForm.subject = "Call";
  app.dealTaskForm.dueAt = "2026-03-20T14:00";
  app.apiRequest = async (url, opts) => {
    if (opts?.method === "POST") {
      assert.equal(opts.body.deal, 17);
      if (++child === 1) throw Object.assign(new Error("invalid"), {status:400});
      return {id: 18};
    }
    return {results:[]};
  };
  await app.createItem();
  assert.equal(app.showModal,true);
  assert.equal(app.editingDealId,17);
  assert.equal(app.dealTaskForm.subject,"Call");
  await app.createItem();
  assert.equal(primary,1);
  assert.equal(child,2);
  assert.equal(app.showModal,false);
});

test("double submit and GET failure do not resubmit",async()=>{
  const app=harness();
  let writes=0;
  app.savePrimary=async()=>{writes++;};
  app.apiRequest=async()=>{throw new Error("offline")};
  await Promise.all([app.createItem(),app.createItem()]);
  assert.equal(app.refreshFailed,true);
  assert.equal(app.showModal,false);
  await app.refreshSaved();
  assert.equal(writes,1);
});

test("uncertain mutation blocks duplicate attempts",async()=>{
  const app=harness();
  let writes=0;
  app.savePrimary=async()=>{ writes++; throw Object.assign(new Error(),{uncertain:true}); };
  await app.createItem();
  await app.createItem();
  assert.equal(writes,1);
  assert.equal(app.showModal,true);
});

test("latest query wins, append deduplicates, list never empties the company cache",async()=>{
  const app=harness();
  app.activeSection="companies";
  const requests=[];
  app.apiRequest=url=>new Promise(resolve=>requests.push({url,resolve}));
  app.search="old";
  const old=app.loadSection("companies");
  app.search="Омск + &";
  const fresh=app.loadSection("companies");
  assert.equal(new URL(requests[1].url,"http://test").searchParams.get("q"),app.search);
  requests[1].resolve({results:[{id:205,name:"Fresh"}],next:"page2",count:2});
  await fresh;
  requests[0].resolve({results:[]});
  await old;
  assert.equal(app.currentItems[0].id,205);
  const append=app.loadNextPageForActiveSection();
  await app.loadNextPageForActiveSection();
  assert.equal(requests.length,3);
  requests[2].resolve({results:[{id:205},{id:206}]});
  await append;
  assert.equal(app.currentItems.length,2);
  app.search="empty";
  const empty=app.loadSection("companies");
  requests[3].resolve({results:[]});
  await empty;
  assert.equal(app.currentItems.length,0);
  assert.equal(app.companyOptions.length,2);
});

test("notification sources paginate independently after a partial failure",async()=>{
  const app=harness();
  app.apiRequest=async url=>{
    if(url.includes("automation-drafts"))throw new Error("offline");
    if(url==="more")return {results:[{id:101}],count:101};
    return {results:Array.from({length:100},(_,i)=>({id:i+1})),next:"more",count:101};
  };
  await Promise.all([app.loadAutomationDrafts(),app.loadAutomationQueue()]);
  await app.loadAutomationPage("automationQueue",true);
  assert.equal(app.automationPages.automationDrafts.error,"offline");
  assert.equal(app.datasets.automationQueue.length,101);
});

test("parent lead keeps its draft across the new task form", async()=>{
  const app=harness();
  app.$refs={};
  app.$nextTick=fn=>fn();
  app.loadTaskTouchOptions=()=>{};
  app.editingLeadId=5;
  app.forms.leads=app.getDefaultForm("leads");
  app.modalBaseline=app.modalSnapshot();
  app.forms.leads.title="Unsaved";
  app.quickAddLeadTask();
  assert.equal(app.modalParentContext.editingLeadId,5);
  await app.restoreModalParentContext();
  assert.equal(app.activeSection,"leads");
  assert.equal(app.forms.leads.title,"Unsaved");
  assert.ok(app.hasPendingChanges());
});

test("cancel company change preserves the recipient and attachments, accepting clears both",async()=>{
  const app=harness();
  app.communicationsSelectedCompanyId=1;
  app.communicationsComposerMode="email";
  app.communicationsComposer={recipient:"a@example.test",bodyText:"Draft"};
  app.communicationsSelectedDocumentKeys=["deal:3"];
  app.confirmDropMessage=()=>false;
  await app.selectCommunicationsCompany(2);
  assert.equal(app.communicationsSelectedCompanyId,1);
  assert.equal(app.communicationsComposer.recipient,"a@example.test");
  assert.equal(app.communicationsSelectedDocumentKeys.length,1);
  app.confirmDropMessage=()=>true;
  app.loadCommunicationsContacts=app.loadCommunicationsDocuments=app.loadCommunicationsTimeline=async()=>{};
  await app.selectCommunicationsCompany(2);
  assert.equal(app.communicationsSelectedCompanyId,2);
  assert.equal(app.communicationsComposer.recipient,"");
  assert.equal(app.communicationsSelectedDocumentKeys.length,0);
});

test("query reset clears only the current section and survives a round trip",()=>{
  const app=harness();
  app.activeSection="tasks";
  app.selectedStatusFilters=["Новая"];
  app.selectedTouchCompanyFilters=["5"];
  app.dueBucket="today";
  app.search="text";
  app.resetList();
  app.applyStatusFiltersForSection("tasks");
  assert.equal(app.selectedStatusFilters.length,0);
  assert.equal(app.selectedTouchCompanyFilters[0],"5");
  assert.equal(app.dueBucket,"");
  assert.equal(app.currentQuery,"/api/v1/activities/?type=task&page_size=100&ordering=crm");
});

test("late company timeline response does not cross the selection boundary",async()=>{
  const app=harness();
  app.communicationsSelectedCompanyId=1;
  let finish;
  const deferred=new Promise(resolve=>{finish=resolve});
  app.apiRequest=()=>deferred;
  const request=app.loadCommunicationsTimeline(1);
  app.communicationsSelectedCompanyId=2;
  app.communicationsMessages=[{id:2}];
  finish({results:[{id:1}]});
  await request;
  assert.equal(app.communicationsMessages.length,1);
  assert.equal(app.communicationsMessages[0].id,2);
});
