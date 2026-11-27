/* Popup state shared by the list, cards, and actions; one popup instance owns it until it closes. */
const state = {
  tabId: null,
  windowId: null,
  currentTabTitle: "",
  currentTabUrl: "",
  activeFilter: "all",
  items: [],
  selection: null,
  diagnostic: null,
};

const DIAGNOSTIC_KEY = "diagnostic:last";

const $ = id => document.getElementById(id);

export { state, DIAGNOSTIC_KEY, $ };
