(() => {
  const config = window.CONNECTU_CONFIG || {};
  const configured = config.supabaseUrl && !config.supabaseUrl.startsWith("YOUR_") &&
    config.supabasePublishableKey && !config.supabasePublishableKey.startsWith("YOUR_");
  const $ = (id) => document.getElementById(id);
  const state = { supabase: null, user: null, mode: "signin", groups: [], activeGroup: null, channel: null, toastTimer: null };
  const authView = $("authView"), appView = $("appView"), groupView = $("groupView");
  const modal = $("actionModal"), modalContent = $("modalContent");

  function notify(message) {
    const toast = $("toast"); toast.textContent = message; toast.classList.add("show");
    clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
  }
  function errorText(error) { return error?.message || "Something went wrong. Please try again."; }
  function showView(view) {
    [authView, appView, groupView].forEach(el => el.classList.add("hidden"));
    view.classList.remove("hidden");
    $("signoutBtn").classList.toggle("hidden", !state.user);
  }
  function setAuthMode(mode) {
    state.mode = mode;
    document.querySelectorAll(".auth-tab").forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
    const signup = mode === "signup";
    $("authTitle").textContent = signup ? "Create your account" : "Welcome back";
    $("authSubtitle").textContent = signup ? "Set up your connectU account." : "Sign in to continue to your groups.";
    $("authSubmit").innerHTML = signup ? 'Create account <span>→</span>' : 'Sign in <span>→</span>';
    $("displayName").classList.toggle("hidden", !signup);
    $("nameLabel").hidden = !signup;
    $("password").autocomplete = signup ? "new-password" : "current-password";
    $("authMessage").textContent = "";
  }
  function openModal(html) { modalContent.innerHTML = html; modal.showModal(); }
  function closeModal() { modal.close(); }
  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  }
  function initials(value) { return (value || "U").trim().split(/\s+/).slice(0,2).map(x => x[0]).join("").toUpperCase(); }

  async function loadGroups() {
    const { data, error } = await state.supabase.from("group_members")
      .select("group_id, role, groups(id, name, description, created_at)")
      .order("joined_at", { ascending: false });
    if (error) throw error;
    state.groups = (data || []).map(row => ({ ...row.groups, role: row.role })).filter(g => g.id);
    $("groupCount").textContent = state.groups.length;
    $("groupList").innerHTML = state.groups.length ? state.groups.map(g => `
      <button class="group-item" data-group="${g.id}">
        <span class="group-icon">${escapeHtml(initials(g.name))}</span>
        <span class="group-meta"><strong>${escapeHtml(g.name)}</strong><small>${escapeHtml(g.description || "Group assignment")}</small></span>
        <span class="group-arrow">↗</span>
      </button>`).join("") : `<div class="empty-state"><div class="empty-icon">▦</div><h3>Your groups will appear here</h3><p>Create a group for an assignment or join one with an invitation key.</p></div>`;
    document.querySelectorAll("[data-group]").forEach(b => b.addEventListener("click", () => openGroup(b.dataset.group)));
  }
  async function openGroup(groupId) {
    const group = state.groups.find(g => g.id === groupId); if (!group) return;
    state.activeGroup = group;
    $("activeGroupName").textContent = group.name;
    $("activeGroupDescription").textContent = group.description || "A space to work together.";
    showView(groupView);
    await loadMessages();
    await loadMemberCount();
    subscribeToMessages();
  }
  async function loadMemberCount() {
    const { count, error } = await state.supabase.from("group_members").select("*", { count:"exact", head:true }).eq("group_id", state.activeGroup.id);
    $("memberCount").textContent = error ? "" : `${count} member${count === 1 ? "" : "s"}`;
  }
  function renderMessages(messages) {
    const box = $("messages");
    if (!messages.length) { box.innerHTML = '<div class="empty-state compact"><h3>Start the conversation</h3><p>Share an idea, ask a question or plan your next step.</p></div>'; return; }
    box.innerHTML = messages.map(m => {
      const mine = m.sender_id === state.user.id;
      const name = m.profiles?.display_name || (mine ? "You" : "Group member");
      const time = new Date(m.created_at).toLocaleString([], { hour:"numeric", minute:"2-digit", day:"numeric", month:"short" });
      return `<article class="message ${mine ? "mine" : ""}"><div class="message-author">${escapeHtml(name)}</div><div class="message-bubble">${escapeHtml(m.body)}</div><div class="message-time">${time}</div></article>`;
    }).join("");
    box.scrollTop = box.scrollHeight;
  }
  async function loadMessages() {
    const { data, error } = await state.supabase.from("messages")
      .select("id, group_id, sender_id, body, created_at, profiles(display_name)")
      .eq("group_id", state.activeGroup.id).order("created_at", { ascending:true }).limit(150);
    if (error) { notify(errorText(error)); return; }
    renderMessages(data || []);
  }
  function subscribeToMessages() {
    if (state.channel) state.supabase.removeChannel(state.channel);
    state.channel = state.supabase.channel("group-" + state.activeGroup.id)
      .on("postgres_changes", { event:"INSERT", schema:"public", table:"messages", filter:"group_id=eq." + state.activeGroup.id }, async payload => {
        const { data } = await state.supabase.from("messages").select("id, group_id, sender_id, body, created_at, profiles(display_name)").eq("id", payload.new.id).single();
        if (data && state.activeGroup?.id === data.group_id) {
          const current = [...$("messages").querySelectorAll(".message")];
          if (current.some(el => el.dataset?.messageId === data.id)) return;
          await loadMessages();
        }
      }).subscribe();
  }
  async function sendMessage(event) {
    event.preventDefault();
    const input = $("messageInput"), body = input.value.trim(); if (!body || !state.activeGroup) return;
    input.disabled = true;
    const { error } = await state.supabase.from("messages").insert({ group_id:state.activeGroup.id, sender_id:state.user.id, body });
    input.disabled = false;
    if (error) { notify(errorText(error)); return; }
    input.value = ""; await loadMessages();
  }
  async function createGroup(event) {
    event.preventDefault();
    const name = $("newGroupName").value.trim(), description = $("newGroupDescription").value.trim();
    if (!name) return;
    const button = $("createGroupSubmit"); button.disabled = true;
    const { data, error } = await state.supabase.rpc("create_group", { p_name:name, p_description:description || null });
    button.disabled = false;
    if (error) { notify(errorText(error)); return; }
    closeModal(); await loadGroups(); notify("Your group is ready."); await openGroup(data);
  }
  async function createInvite() {
    if (!state.activeGroup) return;
    const { data, error } = await state.supabase.rpc("create_group_invite", { p_group_id:state.activeGroup.id });
    if (error) { notify(errorText(error)); return; }
    openModal(`<span class="eyebrow">ONE-TIME INVITATION</span><h2>Invite your teammate</h2><p>Share this key with one person. It expires in 48 hours and can only be used once.</p><div class="invite-code" id="generatedCode">${escapeHtml(data)}</div><button class="button button-primary button-wide" id="copyInvite">Copy invitation key <span>↗</span></button><p class="fine-print">Anyone with this key can join this group until it is used or expires. Only share it with the person you intend to invite.</p>`);
    $("copyInvite").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(data); notify("Invitation key copied."); }
      catch { notify("Select and copy the invitation key."); }
    });
  }
  async function redeemInvite(event) {
    event.preventDefault();
    const code = $("inviteCode").value.trim().toUpperCase(), button = $("redeemSubmit");
    button.disabled = true;
    const { data, error } = await state.supabase.rpc("redeem_group_invite", { p_code:code });
    button.disabled = false;
    if (error) { $("joinError").textContent = error.message; return; }
    closeModal(); await loadGroups(); notify("You've joined the group."); await openGroup(data);
  }
  function showCreateGroup() {
    openModal(`<span class="eyebrow">NEW WORKSPACE</span><h2>Create a group</h2><p>Give your assignment group a name so everyone knows where to meet.</p><form id="createGroupForm"><label class="field-label" for="newGroupName">Group name</label><input class="field" id="newGroupName" maxlength="70" placeholder="e.g. Science project team" required><label class="field-label" for="newGroupDescription">What's it for? <span class="muted">(optional)</span></label><input class="field" id="newGroupDescription" maxlength="180" placeholder="e.g. Year 6 sustainability assignment"><button class="button button-primary button-wide" id="createGroupSubmit" type="submit">Create group <span>→</span></button></form>`);
    $("createGroupForm").addEventListener("submit", createGroup);
  }
  function showJoinGroup() {
    openModal(`<span class="eyebrow">JOIN A WORKSPACE</span><h2>Enter an invitation key</h2><p>Ask the group owner to generate a key and share it with you.</p><form id="joinGroupForm"><label class="field-label" for="inviteCode">Invitation key</label><input class="field" id="inviteCode" maxlength="40" placeholder="CU-XXXXXXXXXXXXXXXXXXXXXXXX" required autocomplete="off"><p class="form-message" id="joinError"></p><button class="button button-primary button-wide" id="redeemSubmit" type="submit">Join group <span>→</span></button></form>`);
    $("joinGroupForm").addEventListener("submit", redeemInvite);
  }
  async function handleAuth(event) {
    event.preventDefault();
    const email = $("email").value.trim(), password = $("password").value, message = $("authMessage");
    const button = $("authSubmit"); button.disabled = true; message.textContent = "";
    let result;
    if (state.mode === "signup") {
      const display_name = $("displayName").value.trim();
      if (!display_name) { message.textContent = "Please enter your name."; button.disabled = false; return; }
      result = await state.supabase.auth.signUp({ email, password, options:{ data:{ display_name } } });
      if (!result.error && !result.data.session) message.style.color = "#9ee2c3";
    } else result = await state.supabase.auth.signInWithPassword({ email, password });
    button.disabled = false;
    if (result.error) { message.style.color = "#ffb6b6"; message.textContent = errorText(result.error); return; }
    if (state.mode === "signup" && !result.data.session) { message.textContent = "Account created. Check your email to confirm your address, then sign in."; return; }
    if (result.data.user) await startSession(result.data.user);
  }
  async function startSession(user) {
    state.user = user;
    const name = user.user_metadata?.display_name || user.email?.split("@")[0] || "there";
    $("userName").textContent = name; $("userAvatar").textContent = initials(name);
    showView(appView);
    try { await loadGroups(); } catch (error) { notify(errorText(error)); }
  }
  async function signOut() {
    if (state.channel) await state.supabase.removeChannel(state.channel);
    await state.supabase.auth.signOut(); state.user = null; state.activeGroup = null; state.groups = [];
    showView(authView); setAuthMode("signin");
  }
  function init() {
    if (!configured || !window.supabase?.createClient) {
      showView(authView);
      $("authMessage").textContent = "Setup needed: add your Supabase URL and publishable key in js/config.js, then run the SQL setup.";
      $("authSubmit").disabled = true;
      return;
    }
    state.supabase = window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey);
    document.querySelectorAll(".auth-tab").forEach(b => b.addEventListener("click", () => setAuthMode(b.dataset.mode)));
    $("authForm").addEventListener("submit", handleAuth);
    $("signoutBtn").addEventListener("click", signOut);
    $("createGroupBtn").addEventListener("click", showCreateGroup);
    $("joinGroupBtn").addEventListener("click", showJoinGroup);
    $("joinGroupLink").addEventListener("click", showJoinGroup);
    $("inviteBtn").addEventListener("click", createInvite);
    $("backToGroups").addEventListener("click", async () => { if(state.channel) await state.supabase.removeChannel(state.channel); state.channel=null; state.activeGroup=null; showView(appView); });
    $("messageForm").addEventListener("submit", sendMessage);
    modal.addEventListener("click", e => { if(e.target === modal) closeModal(); });
    state.supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user) startSession(data.session.user); else showView(authView);
    });
    state.supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user && !state.user) startSession(session.user);
      if (!session && state.user) { state.user=null; showView(authView); }
    });
  }
  init();
})();