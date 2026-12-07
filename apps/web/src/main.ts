import { createPinia } from "pinia";
import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router";
import { migrateLegacyStorage } from "./utils/storageMigration";
import "./styles/base.scss";
import "./styles/motion.scss";
import "./styles/ambient.scss";
import "./styles/personalization.scss";
import "./styles/design-system.scss";

migrateLegacyStorage();

createApp(App).use(createPinia()).use(router).mount("#app");
