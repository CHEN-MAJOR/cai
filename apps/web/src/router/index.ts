import { createRouter, createWebHistory } from "vue-router";

const ChatView = () => import("../views/ChatView.vue");
const SharedConversationView = () => import("../views/SharedConversationView.vue");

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

