import { createRouter, createWebHistory } from "vue-router";
import ChatView from "../views/ChatView.vue";
import SharedConversationView from "../views/SharedConversationView.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: "/",
      name: "chat",
      component: ChatView
    },
    {
      path: "/share/:token",
      name: "shared-conversation",
      component: SharedConversationView
    }
  ]
});

