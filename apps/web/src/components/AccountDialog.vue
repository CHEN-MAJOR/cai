<script setup lang="ts">
import {
  Check,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  LogIn,
  LogOut,
  MonitorSmartphone,
  ShieldCheck,
  UserPlus,
  X
} from "@lucide/vue";
import { computed, ref, toRef, watch } from "vue";
import { useModalFocus } from "../composables/useModalFocus";
import {
  changePassword,
  login,
  logout,
  logoutAllSessions,
  register,
  type AuthUser
} from "../services/api";
import "./account-dialog.css";

const props = defineProps<{ open: boolean; user: AuthUser | null }>();
const emit = defineEmits<{ close: []; changed: [user: AuthUser | null] }>();

const dialog = ref<HTMLElement | null>(null);
const emailInput = ref<HTMLInputElement | null>(null);
const mode = ref<"login" | "register">("login");
const email = ref("");
const password = ref("");
const confirmPassword = ref("");
const name = ref("");
const rememberMe = ref(true);
const error = ref("");
const notice = ref("");
const busy = ref(false);
const showPassword = ref(false);
const showConfirmPassword = ref(false);
const isChangingPassword = ref(false);
const currentPassword = ref("");
const newPassword = ref("");
const confirmNewPassword = ref("");
const showCurrentPassword = ref(false);
const showNewPassword = ref(false);
const showConfirmNewPassword = ref(false);

useModalFocus(toRef(props, "open"), dialog, undefined, emailInput);

const passwordScore = computed(() => scorePassword(password.value));
const newPasswordScore = computed(() => scorePassword(newPassword.value));
const emailValid = computed(() =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())
);
const passwordsMatch = computed(
  () => !confirmPassword.value || password.value === confirmPassword.value
);
const canSubmit = computed(
  () =>
    emailValid.value &&
    password.value.length >= 8 &&
    (mode.value === "login" || password.value === confirmPassword.value) &&
    !busy.value
);
const canChangePassword = computed(
  () =>
    currentPassword.value.length >= 8 &&
    newPassword.value.length >= 8 &&
    newPassword.value === confirmNewPassword.value &&
    currentPassword.value !== newPassword.value &&
    !busy.value
);

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    error.value = "";
    notice.value = "";
    password.value = "";
    confirmPassword.value = "";
    currentPassword.value = "";
    newPassword.value = "";
    confirmNewPassword.value = "";
    isChangingPassword.value = false;
    showPassword.value = false;
    showConfirmPassword.value = false;
    showCurrentPassword.value = false;
    showNewPassword.value = false;
    showConfirmNewPassword.value = false;
  }
);

function switchMode(next: "login" | "register") {
  mode.value = next;
  error.value = "";
  notice.value = "";
  password.value = "";
  confirmPassword.value = "";
  showPassword.value = false;
  showConfirmPassword.value = false;
}

async function submit() {
  if (!canSubmit.value) return;
  if (mode.value === "register" && password.value !== confirmPassword.value) {
    error.value = "两次输入的密码不一致。";
    return;
  }

  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    const user = mode.value === "login"
      ? await login({
          email: email.value.trim(),
          password: password.value,
          rememberMe: rememberMe.value
        })
      : await register({
          email: email.value.trim(),
          password: password.value,
          name: name.value.trim() || undefined,
          rememberMe: rememberMe.value
        });
    password.value = "";
    confirmPassword.value = "";
    emit("changed", user);
    emit("close");
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "登录失败，请稍后重试。";
  } finally {
    busy.value = false;
  }
}

async function signOut() {
  busy.value = true;
  try {
    await logout();
    emit("changed", null);
    emit("close");
  } finally {
    busy.value = false;
  }
}

async function signOutAll() {
  if (!window.confirm("确定退出所有设备？其他设备上的登录都会失效。")) return;
  busy.value = true;
  error.value = "";
  try {
    await logoutAllSessions();
    emit("changed", null);
    emit("close");
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "退出所有设备失败。";
  } finally {
    busy.value = false;
  }
}

function toggleChangePassword() {
  isChangingPassword.value = !isChangingPassword.value;
  currentPassword.value = "";
  newPassword.value = "";
  confirmNewPassword.value = "";
  showCurrentPassword.value = false;
  showNewPassword.value = false;
  showConfirmNewPassword.value = false;
  error.value = "";
  notice.value = "";
}

async function submitPasswordChange() {
  if (!canChangePassword.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    const user = await changePassword({
      currentPassword: currentPassword.value,
      newPassword: newPassword.value
    });
    emit("changed", user);
    currentPassword.value = "";
    newPassword.value = "";
    confirmNewPassword.value = "";
    isChangingPassword.value = false;
    notice.value = "密码已更新，其他设备已退出登录。";
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "修改密码失败。";
  } finally {
    busy.value = false;
  }
}

function scorePassword(value: string) {
  if (!value) return 0;
  if (value.length < 8) return 1;
  if (value.length >= 12 && /[^A-Za-z]/.test(value)) return 3;
  return 2;
}

function strengthLabel(score: number) {
  return ["太短", "较弱", "一般", "较强"][score] ?? "太短";
}
</script>

<template>
  <Transition name="account-fade">
    <div v-if="open" class="account-overlay" @click.self="emit('close')">
      <section ref="dialog" class="account-dialog" role="dialog" aria-modal="true" aria-labelledby="account-title">
        <header>
          <span><ShieldCheck :size="18" /></span>
          <div>
            <p>CAI CLOUD</p>
            <h2 id="account-title">{{ user ? "账户与云同步" : mode === "login" ? "登录 CAI" : "创建账户" }}</h2>
          </div>
          <button type="button" aria-label="关闭" @click="emit('close')"><X :size="18" /></button>
        </header>

        <template v-if="user">
          <div class="account-profile">
            <span>{{ (user.name || user.email || "U").slice(0, 1).toUpperCase() }}</span>
            <div>
              <strong>{{ user.name || "CAI 用户" }}</strong>
              <small>{{ user.email }}</small>
            </div>
          </div>

          <div class="account-sync-state">
            <Check :size="15" />
            <div>
              <strong>云同步已开启</strong>
              <small>会话、分组、附件、知识库和提示词均按账户隔离。</small>
            </div>
          </div>

          <div class="account-actions">
            <button type="button" class="account-action" @click="toggleChangePassword">
              <KeyRound :size="15" />{{ isChangingPassword ? "取消修改" : "修改密码" }}
            </button>
            <button type="button" class="account-action danger" :disabled="busy" @click="signOutAll">
              <MonitorSmartphone :size="15" />退出所有设备
            </button>
          </div>

          <form v-if="isChangingPassword" class="account-change-form" @submit.prevent="submitPasswordChange">
            <label>
              当前密码
              <span class="account-password-field">
                <input v-model="currentPassword" :type="showCurrentPassword ? 'text' : 'password'" autocomplete="current-password" minlength="8" maxlength="128" required />
                <button type="button" aria-label="显示当前密码" @click="showCurrentPassword = !showCurrentPassword">
                  <EyeOff v-if="showCurrentPassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <label>
              新密码
              <span class="account-password-field">
                <input v-model="newPassword" :type="showNewPassword ? 'text' : 'password'" autocomplete="new-password" minlength="8" maxlength="128" required />
                <button type="button" aria-label="显示新密码" @click="showNewPassword = !showNewPassword">
                  <EyeOff v-if="showNewPassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <div v-if="newPassword" class="account-strength">
              <span v-for="level in 3" :key="level" :class="{ filled: newPasswordScore >= level, strong: newPasswordScore === 3 }" />
              <small>{{ strengthLabel(newPasswordScore) }}</small>
            </div>
            <label>
              确认新密码
              <span class="account-password-field">
                <input v-model="confirmNewPassword" :type="showConfirmNewPassword ? 'text' : 'password'" autocomplete="new-password" minlength="8" maxlength="128" required />
                <button type="button" aria-label="显示确认新密码" @click="showConfirmNewPassword = !showConfirmNewPassword">
                  <EyeOff v-if="showConfirmNewPassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <p v-if="confirmNewPassword && newPassword !== confirmNewPassword" class="account-error">两次输入的新密码不一致。</p>
            <p v-if="error" class="account-error">{{ error }}</p>
            <button class="account-submit" type="submit" :disabled="!canChangePassword">
              <LoaderCircle v-if="busy" class="spin" :size="16" /><KeyRound v-else :size="16" />保存新密码
            </button>
          </form>

          <p v-if="notice" class="account-notice">{{ notice }}</p>
          <button class="account-logout" type="button" :disabled="busy" @click="signOut">
            <LoaderCircle v-if="busy" class="spin" :size="15" /><LogOut v-else :size="15" />退出当前登录
          </button>
        </template>

        <template v-else>
          <div class="account-tabs">
            <button type="button" :class="{ active: mode === 'login' }" @click="switchMode('login')">登录</button>
            <button type="button" :class="{ active: mode === 'register' }" @click="switchMode('register')">注册</button>
          </div>

          <form @submit.prevent="submit">
            <label v-if="mode === 'register'">昵称
              <input v-model="name" autocomplete="name" maxlength="80" placeholder="你的称呼" />
            </label>
            <label>邮箱
              <input ref="emailInput" v-model="email" autocomplete="email" type="email" required placeholder="name@example.com" />
            </label>
            <label>密码
              <span class="account-password-field">
                <input v-model="password" :type="showPassword ? 'text' : 'password'" :autocomplete="mode === 'login' ? 'current-password' : 'new-password'" minlength="8" maxlength="128" required placeholder="至少 8 位" />
                <button type="button" aria-label="显示密码" @click="showPassword = !showPassword">
                  <EyeOff v-if="showPassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <div v-if="mode === 'register' && password" class="account-strength">
              <span v-for="level in 3" :key="level" :class="{ filled: passwordScore >= level, strong: passwordScore === 3 }" />
              <small>{{ strengthLabel(passwordScore) }}</small>
            </div>
            <label v-if="mode === 'register'">确认密码
              <span class="account-password-field">
                <input v-model="confirmPassword" :type="showConfirmPassword ? 'text' : 'password'" autocomplete="new-password" minlength="8" maxlength="128" required placeholder="再次输入密码" />
                <button type="button" aria-label="显示确认密码" @click="showConfirmPassword = !showConfirmPassword">
                  <EyeOff v-if="showConfirmPassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <p v-if="confirmPassword && !passwordsMatch" class="account-error">两次输入的密码不一致。</p>
            <label class="account-remember">
              <input v-model="rememberMe" type="checkbox" />
              <span>保持登录 30 天</span>
              <small>不勾选则 1 天</small>
            </label>
            <p v-if="error" class="account-error">{{ error }}</p>
            <button class="account-submit" type="submit" :disabled="!canSubmit">
              <LoaderCircle v-if="busy" class="spin" :size="16" /><LogIn v-else-if="mode === 'login'" :size="16" /><UserPlus v-else :size="16" />{{ busy ? "请稍候" : mode === "login" ? "登录并同步" : "注册并开始同步" }}
            </button>
          </form>

          <p class="account-note">未登录时仍可使用本地访客空间；登录后访客的会话、知识库和提示词会合并到账号。</p>
        </template>
      </section>
    </div>
  </Transition>
</template>
