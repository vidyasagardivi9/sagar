// Local-first auth for the scaffold. Stores a salted scrypt hash of the
// password in electron-store (which is on-disk, OS-protected). Swap to
// Supabase / Auth0 when you go multi-user. The API surface here intentionally
// matches what a remote auth client would expose, so the swap is mechanical.

const crypto = require('crypto');
const { ipcRenderer } = require('electron');

function hash(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

const get = (k) => ipcRenderer.invoke('store.get', k);
const set = (k, v) => ipcRenderer.invoke('store.set', k, v);
const del = (k) => ipcRenderer.invoke('store.delete', k);

async function signup({ email, password, name }) {
  if (!email || !password) throw new Error('Email and password required');
  const key = `users.${email.toLowerCase()}`;
  const existing = await get(key);
  if (existing) throw new Error('Account already exists for this email');
  const salt = crypto.randomBytes(16).toString('hex');
  const record = {
    email: email.toLowerCase(),
    name: name || '',
    salt,
    hash: hash(password, salt),
    createdAt: new Date().toISOString()
  };
  await set(key, record);
  await set('auth.user', { email: record.email, name: record.name });
  return { email: record.email, name: record.name };
}

async function login({ email, password }) {
  const rec = await get(`users.${(email || '').toLowerCase()}`);
  if (!rec) throw new Error('No account found');
  if (hash(password, rec.salt) !== rec.hash) throw new Error('Wrong password');
  await set('auth.user', { email: rec.email, name: rec.name });
  return { email: rec.email, name: rec.name };
}

async function logout() {
  await del('auth.user');
}

async function currentUser() {
  return await get('auth.user');
}

module.exports = { signup, login, logout, currentUser };
