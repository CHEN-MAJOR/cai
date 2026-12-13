<script setup lang="ts">
import {
  Check,
  Clock3,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  LogIn,
  LogOut,
  Mail,
  MailWarning,
  Monitor,
  MonitorSmartphone,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  UserPlus,
  UserX,
  X
} from "@lucide/vue";
import { computed, ref, toRef, watch } from "vue";
import { useModalFocus } from "../composables/useModalFocus";
import OAuthProviderIcon from "./OAuthProviderIcon.vue";
import {
  changePassword,
  deleteAccount,
  exportAccountData,
  fetchAuthAudit,
  fetchAuthProviders,
  fetchAuthSessions,
  fetchOAuthAccounts,
  login,
  logout,
  logoutAllSessions,
  register,
  requestEmailVerification,
  requestPasswordReset,
  resetPassword,
  revokeAuthSession,
  startGithubLink,
  startGithubLogin,
  startGoogleLink,
  startGoogleLogin,
  unlinkGithub,
  unlinkGoogle,
  type AuthAuditEntry,
  type AuthSessionSummary,
  type AuthUser,
  type OAuthAccountSummary
} from "../services/api";
import "./account-dialog.scss";

const props = defineProps<{
  open: boolean;
  user: AuthUser | null;
  resetToken?: string | null;
}>();
const emit = defineEmits<{
  close: [];
  changed: [user: AuthUser | null];
  resetConsumed: [];
}>();

const dialog = ref<HTMLElement | null>(null);
const emailInput = ref<HTMLInputElement | null>(null);
const mode = ref<"login" | "register" | "forgot" | "reset">("login");
const activeResetToken = ref("");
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
const sessions = ref<AuthSessionSummary[]>([]);
const auditLogs = ref<AuthAuditEntry[]>([]);
const showSessions = ref(false);
const showAudit = ref(false);
const securityLoading = ref(false);
const isExporting = ref(false);
const isDeletingAccount = ref(false);
const deletePassword = ref("");
const deleteConfirmation = ref("");
const deleteError = ref("");
const showDeletePassword = ref(false);
const providers = ref<{ github: boolean; google: boolean }>({ github: false, google: false });
const oauthAccounts = ref<OAuthAccountSummary[]>([]);
const isLoadingOAuth = ref(false);

useModalFocus(toRef(props, "open"), dialog, undefined, emailInput);

const passwordScore = computed(() => scorePassword(password.value));
const newPasswordScore = computed(() => scorePassword(newPassword.value));
const resetPasswordScore = computed(() => scorePassword(newPassword.value));
const emailValid = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim()));
const passwordsMatch = computed(() => !confirmPassword.value || password.value === confirmPassword.value);
const canSubmit = computed(
  () =>
    emailValid.value &&
    (mode.value === "login" ? password.value.length >= 1 : password.value.length >= 10) &&
    (mode.value === "login" || password.value === confirmPassword.value) &&
    !busy.value
);
const canResetPassword = computed(
  () =>
    newPassword.value.length >= 10 &&
    newPassword.value === confirmNewPassword.value &&
    Boolean(activeResetToken.value) &&
    !busy.value
);
const canChangePassword = computed(
  () =>
    (!props.user?.hasPassword || currentPassword.value.length >= 1) &&
    newPassword.value.length >= 10 &&
    newPassword.value === confirmNewPassword.value &&
    (!props.user?.hasPassword || currentPassword.value !== newPassword.value) &&
    !busy.value
);
const githubAccount = computed(() => oauthAccounts.value.find((account) => account.provider === "github") ?? null);
const googleAccount = computed(() => oauthAccounts.value.find((account) => account.provider === "google") ?? null);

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
    showSessions.value = false;
    showAudit.value = false;
    isExporting.value = false;
    isDeletingAccount.value = false;
    deletePassword.value = "";
    deleteConfirmation.value = "";
    deleteError.value = "";
    showDeletePassword.value = false;
    void loadProviders();
    if (props.user) void loadOAuthAccounts();
    if (props.resetToken) {
      mode.value = "reset";
      activeResetToken.value = props.resetToken;
    } else if (mode.value === "reset") {
      mode.value = "login";
      activeResetToken.value = "";
    }
    if (props.user) void loadSecurity();
  }
);

watch(
  () => props.resetToken,
  (token) => {
    if (!token) return;
    mode.value = "reset";
    activeResetToken.value = token;
    error.value = "";
    notice.value = "";
  }
);

function switchMode(next: "login" | "register" | "forgot") {
  if (mode.value === "reset") emit("resetConsumed");
  activeResetToken.value = "";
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
    const user =
      mode.value === "login"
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

async function submitForgot() {
  if (!emailValid.value || busy.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await requestPasswordReset(email.value.trim());
    notice.value = "如果该邮箱已注册，重置链接会发送到邮箱。";
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "发送失败，请稍后重试。";
  } finally {
    busy.value = false;
  }
}

async function submitReset() {
  if (!canResetPassword.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await resetPassword(activeResetToken.value, newPassword.value);
    activeResetToken.value = "";
    newPassword.value = "";
    confirmNewPassword.value = "";
    emit("resetConsumed");
    mode.value = "login";
    notice.value = "密码已重置，请使用新密码登录。";
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "重置失败，请重新申请。";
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
      currentPassword: currentPassword.value || undefined,
      newPassword: newPassword.value
    });
    emit("changed", user);
    currentPassword.value = "";
    newPassword.value = "";
    confirmNewPassword.value = "";
    isChangingPassword.value = false;
    notice.value = "密码已更新，其他设备已退出登录。";
    await loadSecurity();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "修改密码失败。";
  } finally {
    busy.value = false;
  }
}

async function resendVerification() {
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    const result = await requestEmailVerification();
    notice.value = result.alreadyVerified
      ? "邮箱已经验证。"
      : result.sent
        ? "验证邮件已发送，请查收。"
        : "验证邮件已生成，但邮件服务尚未配置。";
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "发送验证邮件失败。";
  } finally {
    busy.value = false;
  }
}

async function loadProviders() {
  try {
    providers.value = await fetchAuthProviders();
  } catch {
    providers.value = { github: false, google: false };
  }
}

async function loadOAuthAccounts() {
  if (!props.user) {
    oauthAccounts.value = [];
    return;
  }
  isLoadingOAuth.value = true;
  try {
    oauthAccounts.value = await fetchOAuthAccounts();
  } catch {
    oauthAccounts.value = [];
  } finally {
    isLoadingOAuth.value = false;
  }
}

async function unlinkGithubAccount() {
  if (!window.confirm("确定解绑 GitHub？解绑后只能使用其他登录方式。")) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await unlinkGithub();
    await loadOAuthAccounts();
    notice.value = "GitHub 已解绑。";
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "解绑 GitHub 失败。";
  } finally {
    busy.value = false;
  }
}

async function unlinkGoogleAccount() {
  if (!window.confirm("确定解绑 Google？解绑后只能使用其他登录方式。")) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await unlinkGoogle();
    await loadOAuthAccounts();
    notice.value = "Google 已解绑。";
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "解绑 Google 失败。";
  } finally {
    busy.value = false;
  }
}

async function loadSecurity() {
  securityLoading.value = true;
  try {
    const [nextSessions, nextAudit] = await Promise.all([fetchAuthSessions(), fetchAuthAudit()]);
    sessions.value = nextSessions;
    auditLogs.value = nextAudit;
  } catch {
    // Security details are supplementary; keep the account actions usable.
  } finally {
    securityLoading.value = false;
  }
}

async function toggleSessions() {
  showSessions.value = !showSessions.value;
  if (showSessions.value) await loadSecurity();
}

async function toggleAudit() {
  showAudit.value = !showAudit.value;
  if (showAudit.value) await loadSecurity();
}

async function revokeSession(session: AuthSessionSummary) {
  if (!window.confirm(session.current ? "退出当前设备？" : "让该设备退出登录？")) return;
  busy.value = true;
  error.value = "";
  try {
    await revokeAuthSession(session.id);
    if (session.current) {
      emit("changed", null);
      emit("close");
      return;
    }
    await loadSecurity();
    notice.value = "该设备已退出登录。";
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "退出设备失败。";
  } finally {
    busy.value = false;
  }
}

async function downloadExport() {
  if (isExporting.value) return;
  isExporting.value = true;
  error.value = "";
  notice.value = "";
  try {
    const { blob, filename } = await exportAccountData();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    notice.value = "数据导出已开始下载。";
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "导出失败，请稍后重试。";
  } finally {
    isExporting.value = false;
  }
}

function toggleDeleteAccount() {
  isDeletingAccount.value = !isDeletingAccount.value;
  deletePassword.value = "";
  deleteConfirmation.value = "";
  deleteError.value = "";
  showDeletePassword.value = false;
  error.value = "";
  notice.value = "";
}

async function confirmDeleteAccount() {
  if (!deletePassword.value || deleteConfirmation.value !== "DELETE" || busy.value) return;
  busy.value = true;
  deleteError.value = "";
  error.value = "";
  try {
    await deleteAccount({
      password: deletePassword.value,
      confirmation: deleteConfirmation.value
    });
    emit("changed", null);
    emit("close");
  } catch (reason) {
    deleteError.value = reason instanceof Error ? reason.message : "注销失败，请稍后重试。";
  } finally {
    busy.value = false;
  }
}

function scorePassword(value: string) {
  if (!value) return 0;
  if (value.length < 10) return 1;
  if (value.length >= 14 && /[^A-Za-z]/.test(value)) return 3;
  return 2;
}

function strengthLabel(score: number) {
  return ["太短", "较弱", "一般", "较强"][score] ?? "太短";
}

function deviceLabel(userAgent: string | null) {
  if (!userAgent) return "未知设备";
  if (/iphone|ipad|ios/i.test(userAgent)) return "iPhone / iPad";
  if (/android/i.test(userAgent)) return "Android 设备";
  if (/mac os/i.test(userAgent)) return "Mac";
  if (/windows/i.test(userAgent)) return "Windows";
  if (/linux/i.test(userAgent)) return "Linux";
  return "浏览器设备";
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const auditLabels: Record<string, string> = {
  register: "注册账号",
  login_success: "登录成功",
  login_failed: "登录失败",
  login_locked: "登录锁定",
  logout: "退出登录",
  logout_all: "退出所有设备",
  password_change: "修改密码",
  password_reset_request: "申请重置密码",
  password_reset: "重置密码",
  email_verify_request: "发送验证邮件",
  email_verified: "完成邮箱验证",
  session_revoked: "撤销登录设备",
  data_export: "导出账号数据",
  account_deleted: "注销账号",
  oauth_login: "GitHub 登录",
  oauth_register: "GitHub 注册",
  oauth_link: "绑定 GitHub",
  oauth_unlink: "解绑 GitHub",
  oauth_error: "GitHub 登录失败"
};

function auditLabel(event: string) {
  return auditLabels[event] ?? event;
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
            <h2 id="account-title">
              {{
                user
                  ? "账户与云同步"
                  : mode === "login"
                    ? "登录 CAI"
                    : mode === "register"
                      ? "创建账户"
                      : mode === "forgot"
                        ? "找回密码"
                        : "重置密码"
              }}
            </h2>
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
            <span v-if="user.emailVerified" class="account-verified" title="邮箱已验证"
              ><ShieldCheck :size="13" />已验证</span
            >
            <span v-else class="account-unverified" title="邮箱未验证"><MailWarning :size="13" />未验证</span>
          </div>

          <div v-if="!user.emailVerified" class="account-verify">
            <Mail :size="15" />
            <div>
              <strong>验证你的邮箱</strong>
              <small>验证后可用于找回密码和接收安全通知。</small>
            </div>
            <button type="button" :disabled="busy" @click="resendVerification">发送</button>
          </div>

          <div class="account-sync-state">
            <Check :size="15" />
            <div>
              <strong>云同步已开启</strong>
              <small>会话、分组、附件、知识库和提示词均按账户隔离。</small>
            </div>
          </div>

          <div class="account-methods">
            <div class="account-method">
              <div>
                <strong>邮箱密码</strong>
                <small>{{ user.hasPassword ? "已设置本地密码" : "未设置本地密码，可通过登录页“忘记密码”设置" }}</small>
              </div>
              <span class="account-method-state" :class="{ active: user.hasPassword }">{{
                user.hasPassword ? "已启用" : "未设置"
              }}</span>
            </div>
            <div class="account-method">
              <div>
                <strong>GitHub</strong>
                <small>{{
                  isLoadingOAuth ? "正在读取绑定状态" : githubAccount ? `@${githubAccount.login}` : "未绑定"
                }}</small>
              </div>
              <button v-if="githubAccount" type="button" :disabled="busy" @click="unlinkGithubAccount">解绑</button>
              <button v-else-if="providers.github" type="button" :disabled="busy" @click="startGithubLink">绑定</button>
            </div>
            <div class="account-method">
              <div>
                <strong>Google</strong>
                <small>{{
                  isLoadingOAuth
                    ? "正在读取绑定状态"
                    : googleAccount
                      ? googleAccount.email || googleAccount.login || "已绑定"
                      : "未绑定"
                }}</small>
              </div>
              <button v-if="googleAccount" type="button" :disabled="busy" @click="unlinkGoogleAccount">解绑</button>
              <button v-else-if="providers.google" type="button" :disabled="busy" @click="startGoogleLink">绑定</button>
            </div>
          </div>

          <div class="account-actions">
            <button type="button" class="account-action" @click="toggleChangePassword">
              <KeyRound :size="15" />{{ isChangingPassword ? "取消" : user.hasPassword ? "修改密码" : "设置密码" }}
            </button>
            <button type="button" class="account-action danger" :disabled="busy" @click="signOutAll">
              <MonitorSmartphone :size="15" />退出所有设备
            </button>
          </div>

          <form v-if="isChangingPassword" class="account-change-form" @submit.prevent="submitPasswordChange">
            <p v-if="!user.hasPassword" class="account-recovery-note">
              当前账号通过第三方登录创建。设置本地密码后，也可以使用邮箱密码登录。
            </p>
            <label v-if="user.hasPassword">
              当前密码
              <span class="account-password-field">
                <input
                  v-model="currentPassword"
                  :type="showCurrentPassword ? 'text' : 'password'"
                  autocomplete="current-password"
                  maxlength="128"
                  required
                />
                <button type="button" aria-label="显示当前密码" @click="showCurrentPassword = !showCurrentPassword">
                  <EyeOff v-if="showCurrentPassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <label>
              新密码
              <span class="account-password-field">
                <input
                  v-model="newPassword"
                  :type="showNewPassword ? 'text' : 'password'"
                  autocomplete="new-password"
                  minlength="10"
                  maxlength="128"
                  required
                />
                <button type="button" aria-label="显示新密码" @click="showNewPassword = !showNewPassword">
                  <EyeOff v-if="showNewPassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <div v-if="newPassword" class="account-strength">
              <span
                v-for="level in 3"
                :key="level"
                :class="{ filled: newPasswordScore >= level, strong: newPasswordScore === 3 }"
              />
              <small>{{ strengthLabel(newPasswordScore) }}</small>
            </div>
            <label>
              确认新密码
              <span class="account-password-field">
                <input
                  v-model="confirmNewPassword"
                  :type="showConfirmNewPassword ? 'text' : 'password'"
                  autocomplete="new-password"
                  minlength="10"
                  maxlength="128"
                  required
                />
                <button
                  type="button"
                  aria-label="显示确认新密码"
                  @click="showConfirmNewPassword = !showConfirmNewPassword"
                >
                  <EyeOff v-if="showConfirmNewPassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <p v-if="confirmNewPassword && newPassword !== confirmNewPassword" class="account-error">
              两次输入的新密码不一致。
            </p>
            <p v-if="error" class="account-error">{{ error }}</p>
            <button class="account-submit" type="submit" :disabled="!canChangePassword">
              <LoaderCircle v-if="busy" class="spin" :size="16" /><KeyRound v-else :size="16" />保存新密码
            </button>
          </form>

          <p v-if="notice" class="account-notice">{{ notice }}</p>

          <div class="account-security-tabs">
            <button type="button" :class="{ active: showSessions }" @click="toggleSessions">
              <Monitor :size="14" />登录设备
            </button>
            <button type="button" :class="{ active: showAudit }" @click="toggleAudit">
              <Clock3 :size="14" />安全活动
            </button>
          </div>

          <div v-if="showSessions" class="account-security-list">
            <div v-if="securityLoading" class="account-security-loading">
              <LoaderCircle class="spin" :size="14" />正在读取…
            </div>
            <template v-else>
              <div v-for="session in sessions" :key="session.id" class="account-session-row">
                <Monitor :size="15" />
                <div>
                  <strong>{{ deviceLabel(session.userAgent) }}<em v-if="session.current">本机</em></strong>
                  <small>{{ session.ipAddress || "未知 IP" }} · {{ formatTime(session.lastUsedAt) }}</small>
                </div>
                <button type="button" :disabled="busy" @click="revokeSession(session)">退出</button>
              </div>
              <p v-if="!sessions.length" class="account-empty">没有其他有效登录设备。</p>
            </template>
          </div>

          <div v-if="showAudit" class="account-security-list">
            <div v-if="securityLoading" class="account-security-loading">
              <LoaderCircle class="spin" :size="14" />正在读取…
            </div>
            <template v-else>
              <div v-for="entry in auditLogs" :key="entry.id" class="account-audit-row">
                <span :class="{ failed: !entry.success }" />
                <div>
                  <strong>{{ auditLabel(entry.event) }}</strong>
                  <small>{{ formatTime(entry.createdAt) }} · {{ entry.ipAddress || "未知 IP" }}</small>
                </div>
              </div>
              <p v-if="!auditLogs.length" class="account-empty">暂无安全活动记录。</p>
            </template>
          </div>

          <div class="account-data-actions">
            <button type="button" class="account-action" :disabled="isExporting || busy" @click="downloadExport">
              <LoaderCircle v-if="isExporting" class="spin" :size="15" /><Download v-else :size="15" />{{
                isExporting ? "正在导出" : "导出数据"
              }}
            </button>
            <button type="button" class="account-action danger" :disabled="busy" @click="toggleDeleteAccount">
              <UserX :size="15" />{{ isDeletingAccount ? "取消注销" : "注销账号" }}
            </button>
          </div>

          <div v-if="isDeletingAccount" class="account-delete-form">
            <div class="account-delete-warning">
              <TriangleAlert :size="17" />
              <div>
                <strong>注销后无法恢复</strong>
                <small>会话、消息、附件、知识库、提示词和登录会话都会被永久删除。</small>
              </div>
            </div>
            <label>
              当前密码
              <span class="account-password-field">
                <input
                  v-model="deletePassword"
                  :type="showDeletePassword ? 'text' : 'password'"
                  autocomplete="current-password"
                  maxlength="128"
                  required
                />
                <button type="button" aria-label="显示当前密码" @click="showDeletePassword = !showDeletePassword">
                  <EyeOff v-if="showDeletePassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <label>
              输入 DELETE 确认
              <input v-model="deleteConfirmation" autocomplete="off" maxlength="6" placeholder="DELETE" />
            </label>
            <p v-if="deleteError" class="account-error">{{ deleteError }}</p>
            <div class="account-delete-actions">
              <button type="button" @click="toggleDeleteAccount">取消</button>
              <button
                type="button"
                class="danger"
                :disabled="busy || !deletePassword || deleteConfirmation !== 'DELETE'"
                @click="confirmDeleteAccount"
              >
                <LoaderCircle v-if="busy" class="spin" :size="15" /><Trash2 v-else :size="15" />永久注销
              </button>
            </div>
          </div>

          <button class="account-logout" type="button" :disabled="busy" @click="signOut">
            <LoaderCircle v-if="busy" class="spin" :size="15" /><LogOut v-else :size="15" />退出当前登录
          </button>
        </template>

        <template v-else>
          <div v-if="mode !== 'forgot' && mode !== 'reset'" class="account-tabs">
            <button type="button" :class="{ active: mode === 'login' }" @click="switchMode('login')">登录</button>
            <button type="button" :class="{ active: mode === 'register' }" @click="switchMode('register')">注册</button>
          </div>

          <div
            v-if="(providers.github || providers.google) && (mode === 'login' || mode === 'register')"
            class="account-oauth"
          >
            <button
              v-if="providers.github"
              class="oauth-button oauth-button--github"
              type="button"
              @click="startGithubLogin"
            >
              <OAuthProviderIcon provider="github" />使用 GitHub 登录
            </button>
            <button
              v-if="providers.google"
              class="oauth-button oauth-button--google"
              type="button"
              @click="startGoogleLogin"
            >
              <OAuthProviderIcon provider="google" />使用 Google 登录
            </button>
            <span>或使用邮箱</span>
          </div>

          <form
            v-if="mode === 'forgot' || mode === 'reset'"
            class="account-recovery-form"
            @submit.prevent="mode === 'forgot' ? submitForgot() : submitReset()"
          >
            <p class="account-recovery-note">
              {{
                mode === "forgot"
                  ? "输入注册邮箱，我们会发送重置链接。为保护隐私，无论邮箱是否存在都会返回相同结果。"
                  : "设置一个新的登录密码。重置成功后，所有设备都需要重新登录。"
              }}
            </p>
            <label v-if="mode === 'forgot'"
              >邮箱
              <input
                ref="emailInput"
                v-model="email"
                autocomplete="email"
                type="email"
                required
                placeholder="name@example.com"
              />
            </label>
            <template v-else>
              <label
                >新密码
                <span class="account-password-field">
                  <input
                    v-model="newPassword"
                    :type="showNewPassword ? 'text' : 'password'"
                    autocomplete="new-password"
                    minlength="10"
                    maxlength="128"
                    required
                    placeholder="至少 10 位"
                  />
                  <button type="button" aria-label="显示新密码" @click="showNewPassword = !showNewPassword">
                    <EyeOff v-if="showNewPassword" :size="16" /><Eye v-else :size="16" />
                  </button>
                </span>
              </label>
              <div v-if="newPassword" class="account-strength">
                <span
                  v-for="level in 3"
                  :key="level"
                  :class="{ filled: resetPasswordScore >= level, strong: resetPasswordScore === 3 }"
                />
                <small>{{ strengthLabel(resetPasswordScore) }}</small>
              </div>
              <label
                >确认新密码
                <input
                  v-model="confirmNewPassword"
                  :type="showConfirmNewPassword ? 'text' : 'password'"
                  autocomplete="new-password"
                  minlength="10"
                  maxlength="128"
                  required
                  placeholder="再次输入新密码"
                />
              </label>
              <p v-if="confirmNewPassword && newPassword !== confirmNewPassword" class="account-error">
                两次输入的新密码不一致。
              </p>
            </template>
            <p v-if="error" class="account-error">{{ error }}</p>
            <p v-if="notice" class="account-notice">{{ notice }}</p>
            <button v-if="mode === 'forgot'" class="account-submit" type="submit" :disabled="!emailValid || busy">
              <LoaderCircle v-if="busy" class="spin" :size="16" /><Mail v-else :size="16" />发送重置链接
            </button>
            <button v-else class="account-submit" type="submit" :disabled="!canResetPassword">
              <LoaderCircle v-if="busy" class="spin" :size="16" /><KeyRound v-else :size="16" />保存新密码
            </button>
            <button class="account-text-button" type="button" @click="switchMode('login')">返回登录</button>
          </form>

          <form v-else @submit.prevent="submit">
            <label v-if="mode === 'register'"
              >昵称
              <input v-model="name" autocomplete="name" maxlength="80" placeholder="你的称呼" />
            </label>
            <label
              >邮箱
              <input
                ref="emailInput"
                v-model="email"
                autocomplete="email"
                type="email"
                required
                placeholder="name@example.com"
              />
            </label>
            <label
              >密码
              <span class="account-password-field">
                <input
                  v-model="password"
                  :type="showPassword ? 'text' : 'password'"
                  :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
                  :minlength="mode === 'login' ? undefined : 10"
                  maxlength="128"
                  required
                  placeholder="至少 10 位"
                />
                <button type="button" aria-label="显示密码" @click="showPassword = !showPassword">
                  <EyeOff v-if="showPassword" :size="16" /><Eye v-else :size="16" />
                </button>
              </span>
            </label>
            <div v-if="mode === 'register' && password" class="account-strength">
              <span
                v-for="level in 3"
                :key="level"
                :class="{ filled: passwordScore >= level, strong: passwordScore === 3 }"
              />
              <small>{{ strengthLabel(passwordScore) }}</small>
            </div>
            <label v-if="mode === 'register'"
              >确认密码
              <span class="account-password-field">
                <input
                  v-model="confirmPassword"
                  :type="showConfirmPassword ? 'text' : 'password'"
                  autocomplete="new-password"
                  minlength="10"
                  maxlength="128"
                  required
                  placeholder="再次输入密码"
                />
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
            <p v-if="notice" class="account-notice">{{ notice }}</p>
            <button class="account-submit" type="submit" :disabled="!canSubmit">
              <LoaderCircle v-if="busy" class="spin" :size="16" /><LogIn
                v-else-if="mode === 'login'"
                :size="16"
              /><UserPlus v-else :size="16" />{{ busy ? "请稍候" : mode === "login" ? "登录并同步" : "注册并开始同步" }}
            </button>
            <button v-if="mode === 'login'" class="account-text-button" type="button" @click="switchMode('forgot')">
              忘记密码？
            </button>
          </form>

          <p class="account-note">未登录时仍可使用本地访客空间；登录后访客的会话、知识库和提示词会合并到账号。</p>
        </template>
      </section>
    </div>
  </Transition>
</template>
