const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 4812;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-'));
const dbPath = path.join(dir, 'data', 'db.json');
let server;

// Сервер запускается из временной папки, чтобы не трогать настоящую базу.
test.before(async () => {
  fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(dir, 'server.js'));
  server = spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...process.env, PORT } });
  await new Promise((resolve, reject) => {
    server.stdout.once('data', resolve);
    server.once('exit', () => reject(new Error('Сервер не запустился')));
  });
});

test.after(() => {
  server.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function api(url, body, token) {
  const response = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}` },
    body: body && JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

test('пароль и токен не лежат в базе открытым текстом', async () => {
  const user = { name: 'Аня', email: 'anya@example.com', password: 'secret-1', role: 'organizer' };
  const { data } = await api('/api/register', user);
  await api('/api/register', { ...user, email: 'olya@example.com' });

  const saved = fs.readFileSync(dbPath, 'utf8');
  assert.ok(!saved.includes('secret-1') && !saved.includes(data.token));
  const [first, second] = JSON.parse(saved).users;
  assert.notStrictEqual(first.passwordHash, second.passwordHash); // пароль один, соль разная
  assert.strictEqual(fs.statSync(dbPath).mode & 0o777, 0o600);
});

test('вход проверяет пароль и отключает старый токен', async () => {
  const user = { name: 'Ира', email: 'ira@example.com', password: 'secret-2' };
  const old = (await api('/api/register', user)).data.token;
  assert.strictEqual((await api('/api/login', { ...user, password: 'wrong' })).status, 401);

  const login = await api('/api/login', user);
  assert.strictEqual(login.status, 200);
  assert.strictEqual((await api('/api/me', null, login.data.token)).status, 200);
  assert.strictEqual((await api('/api/me', null, old)).status, 401);
});

test('комната не показывает почту, а картинка бывает только http(s)', async () => {
  const { token } = (await api('/api/register', {
    name: 'Лена', email: 'lena@example.com', password: 'secret-3', role: 'organizer'
  })).data;
  const question = { text: '2+2?', options: ['4', '5'], correctAnswers: [0] };
  const quiz = (await api('/api/quizzes', {
    title: 'Тест',
    category: 'Разное',
    questions: [
      { ...question, imageUrl: 'javascript:alert(1)' },
      { ...question, imageUrl: 'https://example.com/a.png' }
    ]
  }, token)).data;
  assert.deepStrictEqual(quiz.questions.map(item => item.imageUrl), ['', 'https://example.com/a.png']);

  const room = (await api(`/api/quizzes/${quiz.id}/room`, {}, token)).data;
  assert.deepStrictEqual(Object.keys(room.participants[0]), ['id', 'name']);
});
