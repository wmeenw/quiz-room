const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'data', 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
};

const sockets = new Set();
const rooms = new Map();

function readDb() {
  if (!fs.existsSync(DB_PATH)) return { users: [], quizzes: [], history: [] };
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}

function writeDb(db) {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  // В файле почты и хеши, поэтому читать его может только владелец.
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), { mode: 0o600 });
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

function parseBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error('Слишком большой запрос'));
      }
    });
    request.on('end', () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Некорректный JSON'));
      }
    });
  });
}

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

// scrypt медленный, а соль у каждого своя: украденные хеши трудно подобрать.
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function checkPassword(password, stored) {
  const actual = Buffer.from(hashPassword(password, stored.split(':')[0]));
  const expected = Buffer.from(stored);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Токен случайный и длинный, поэтому для него хватает быстрого хеша.
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function findByToken(db, token) {
  const tokenHash = hashToken(token);
  return db.users.find(user => user.tokenHash === tokenHash);
}

function imageUrl(value) {
  const url = String(value || '').trim();
  return /^https?:\/\//i.test(url) ? url : '';
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

function getToken(request) {
  const header = request.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

function getUserByToken(db, request) {
  return findByToken(db, getToken(request));
}

function requireUser(db, request, response) {
  const user = getUserByToken(db, request);
  if (!user) {
    sendJson(response, 401, { error: 'Нужно войти в аккаунт' });
    return null;
  }
  return user;
}

function randomRoomCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function createRoomState(quiz, organizer) {
  return {
    code: randomRoomCode(),
    quizId: quiz.id,
    quizTitle: quiz.title,
    organizerId: organizer.id,
    organizerName: organizer.name,
    status: 'waiting',
    currentIndex: -1,
    participants: new Map(),
    answers: new Map(),
    scores: new Map(),
    startedAt: null,
    endedAt: null
  };
}

function roomSnapshot(room) {
  const participants = [...room.participants.values()].map(({ id, name }) => ({ id, name }));
  const leaderboard = [...room.scores.entries()]
    .map(([userId, score]) => {
      const user = room.participants.get(userId);
      return { userId, name: user ? user.name : 'Участник', score };
    })
    .sort((a, b) => b.score - a.score);

  return {
    code: room.code,
    quizId: room.quizId,
    organizerId: room.organizerId,
    quizTitle: room.quizTitle,
    organizerName: room.organizerName,
    status: room.status,
    currentIndex: room.currentIndex,
    participants,
    leaderboard
  };
}

function currentQuestionForRoom(room) {
  if (room.currentIndex < 0 || room.status !== 'running') {
    return null;
  }

  const db = readDb();
  const quiz = db.quizzes.find(item => item.id === room.quizId);
  const question = quiz && quiz.questions[room.currentIndex];

  if (!question) {
    return null;
  }

  return {
    id: question.id,
    text: question.text,
    imageUrl: question.imageUrl,
    type: question.type,
    options: question.options,
    timeLimit: Number(quiz.timeLimit) || 30,
    endsAt: room.questionEndsAt,
    index: room.currentIndex,
    total: quiz.questions.length
  };
}

function openQuestion(room) {
  const db = readDb();
  const quiz = db.quizzes.find(item => item.id === room.quizId);
  const timeLimit = Number(quiz && quiz.timeLimit) || 30;
  room.questionEndsAt = Date.now() + timeLimit * 1000;
}

function encodeFrame(data) {
  const payload = Buffer.from(JSON.stringify(data));
  const length = payload.length;

  if (length < 126) {
    return Buffer.concat([Buffer.from([0x81, length]), payload]);
  }

  if (length < 65536) {
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
    return Buffer.concat([header, payload]);
  }

  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(length), 2);
  return Buffer.concat([header, payload]);
}

function decodeFrame(buffer) {
  const firstByte = buffer[0];
  const opcode = firstByte & 0x0f;
  if (opcode === 0x8) {
    return null;
  }

  const secondByte = buffer[1];
  const masked = Boolean(secondByte & 0x80);
  let length = secondByte & 0x7f;
  let offset = 2;

  if (length === 126) {
    length = buffer.readUInt16BE(offset);
    offset += 2;
  } else if (length === 127) {
    length = Number(buffer.readBigUInt64BE(offset));
    offset += 8;
  }

  let payload = buffer.slice(offset, offset + length);

  if (masked) {
    const mask = buffer.slice(offset, offset + 4);
    offset += 4;
    payload = buffer.slice(offset, offset + length);
    for (let index = 0; index < payload.length; index += 1) {
      payload[index] ^= mask[index % 4];
    }
  }

  return JSON.parse(payload.toString('utf8'));
}

function send(socket, data) {
  if (!socket.destroyed) {
    socket.write(encodeFrame(data));
  }
}

function broadcastRoom(room, data) {
  sockets.forEach(client => {
    if (client.roomCode === room.code) {
      send(client, data);
    }
  });
}

function persistRoomHistory(room) {
  const db = readDb();
  const quiz = db.quizzes.find(item => item.id === room.quizId);
  const result = {
    id: id('history'),
    quizId: room.quizId,
    quizTitle: room.quizTitle,
    organizerId: room.organizerId,
    roomCode: room.code,
    startedAt: room.startedAt,
    endedAt: room.endedAt,
    leaderboard: [...room.scores.entries()]
      .map(([userId, score]) => {
        const user = db.users.find(item => item.id === userId);
        return { userId, name: user ? user.name : 'Участник', score };
      })
      .sort((a, b) => b.score - a.score)
  };

  db.history.push(result);
  if (quiz) {
    quiz.lastRunAt = result.endedAt;
  }
  writeDb(db);
}

function closeCurrentQuestion(room) {
  const db = readDb();
  const quiz = db.quizzes.find(item => item.id === room.quizId);
  const question = quiz && quiz.questions[room.currentIndex];
  if (!question) {
    return;
  }

  const answers = room.answers.get(question.id) || new Map();
  answers.forEach((answer, userId) => {
    const correct = [...question.correctAnswers].sort().join('|');
    const selected = [...answer.selectedAnswers].sort().join('|');
    if (correct === selected) {
      room.scores.set(userId, (room.scores.get(userId) || 0) + Number(question.points || 1));
    }
  });
}

function handleWsMessage(socket, message) {
  const db = readDb();
  const user = findByToken(db, message.token);

  if (!user) {
    send(socket, { type: 'error', message: 'Нужно войти в аккаунт' });
    return;
  }

  if (message.type === 'join-room') {
    const room = rooms.get(message.code);
    if (!room) {
      send(socket, { type: 'error', message: 'Комната не найдена' });
      return;
    }

    room.participants.set(user.id, user);
    if (!room.scores.has(user.id)) {
      room.scores.set(user.id, 0);
    }
    socket.userId = user.id;
    socket.roomCode = room.code;
    send(socket, { type: 'room-state', room: roomSnapshot(room), question: currentQuestionForRoom(room) });
    broadcastRoom(room, { type: 'room-state', room: roomSnapshot(room), question: currentQuestionForRoom(room) });
  }

  if (message.type === 'start-quiz') {
    const room = rooms.get(message.code);
    if (!room || room.organizerId !== user.id) {
      send(socket, { type: 'error', message: 'Только организатор может запускать квиз' });
      return;
    }

    room.status = 'running';
    room.startedAt = new Date().toISOString();
    room.currentIndex = 0;
    room.answers.clear();
    openQuestion(room);
    broadcastRoom(room, { type: 'question', room: roomSnapshot(room), question: currentQuestionForRoom(room) });
  }

  if (message.type === 'next-question') {
    const room = rooms.get(message.code);
    if (!room || room.organizerId !== user.id) {
      send(socket, { type: 'error', message: 'Только организатор может переключать задания' });
      return;
    }

    closeCurrentQuestion(room);
    const quiz = db.quizzes.find(item => item.id === room.quizId);
    if (quiz && room.currentIndex + 1 < quiz.questions.length) {
      room.currentIndex += 1;
      openQuestion(room);
      broadcastRoom(room, { type: 'question', room: roomSnapshot(room), question: currentQuestionForRoom(room) });
    } else {
      room.status = 'finished';
      room.endedAt = new Date().toISOString();
      persistRoomHistory(room);
      broadcastRoom(room, { type: 'finished', room: roomSnapshot(room), question: null });
    }
  }

  if (message.type === 'answer') {
    const room = rooms.get(message.code);
    const question = currentQuestionForRoom(room || {});
    if (!room || room.status !== 'running' || !question) {
      send(socket, { type: 'error', message: 'Сейчас нет активного вопроса' });
      return;
    }

    if (room.questionEndsAt && Date.now() > room.questionEndsAt) {
      send(socket, { type: 'error', message: 'Время ответа на этот вопрос закончилось' });
      return;
    }

    if (!room.answers.has(question.id)) {
      room.answers.set(question.id, new Map());
    }

    room.answers.get(question.id).set(user.id, {
      selectedAnswers: Array.isArray(message.selectedAnswers) ? message.selectedAnswers : [],
      answeredAt: new Date().toISOString()
    });

    send(socket, { type: 'answer-saved', questionId: question.id });
  }
}

async function handleApi(request, response) {
  try {
    const db = readDb();
    const url = new URL(request.url, `http://${request.headers.host}`);

    if (request.method === 'POST' && url.pathname === '/api/register') {
      const body = await parseBody(request);
      const exists = db.users.some(user => user.email.toLowerCase() === String(body.email || '').toLowerCase());
      if (exists) {
        sendJson(response, 409, { error: 'Пользователь с такой почтой уже есть' });
        return;
      }

      const token = id('token');
      const user = {
        id: id('user'),
        name: String(body.name || '').trim(),
        email: String(body.email || '').trim().toLowerCase(),
        role: body.role === 'organizer' ? 'organizer' : 'participant',
        passwordHash: hashPassword(String(body.password || '')),
        tokenHash: hashToken(token),
        createdAt: new Date().toISOString()
      };

      if (!user.name || !user.email || !body.password) {
        sendJson(response, 400, { error: 'Заполните имя, почту и пароль' });
        return;
      }

      db.users.push(user);
      writeDb(db);
      sendJson(response, 201, { token, user: publicUser(user) });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/login') {
      const body = await parseBody(request);
      const user = db.users.find(item => item.email === String(body.email || '').trim().toLowerCase());
      if (!user || !checkPassword(String(body.password || ''), user.passwordHash)) {
        sendJson(response, 401, { error: 'Неверная почта или пароль' });
        return;
      }

      // Новый вход выдаёт новый токен, старый перестаёт работать.
      const token = id('token');
      user.tokenHash = hashToken(token);
      writeDb(db);
      sendJson(response, 200, { token, user: publicUser(user) });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/me') {
      const user = requireUser(db, request, response);
      if (!user) {
        return;
      }

      const createdQuizzes = db.quizzes.filter(quiz => quiz.organizerId === user.id);
      const history = db.history.filter(item => {
        return item.organizerId === user.id || item.leaderboard.some(row => row.userId === user.id);
      });

      sendJson(response, 200, { user: publicUser(user), createdQuizzes, history });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/quizzes') {
      const user = requireUser(db, request, response);
      if (!user) {
        return;
      }

      sendJson(response, 200, db.quizzes.filter(quiz => quiz.organizerId === user.id));
      return;
    }

    if (request.method === 'DELETE' && url.pathname.startsWith('/api/quizzes/')) {
      const user = requireUser(db, request, response);
      if (!user) {
        return;
      }

      const quizId = url.pathname.split('/')[3];
      const quiz = db.quizzes.find(item => item.id === quizId);
      if (!quiz || quiz.organizerId !== user.id) {
        sendJson(response, 404, { error: 'Квиз не найден' });
        return;
      }

      db.quizzes = db.quizzes.filter(item => item.id !== quizId);
      writeDb(db);
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/quizzes') {
      const user = requireUser(db, request, response);
      if (!user) {
        return;
      }

      if (user.role !== 'organizer') {
        sendJson(response, 403, { error: 'Создавать квизы может только организатор' });
        return;
      }

      const body = await parseBody(request);
      const quiz = {
        id: id('quiz'),
        organizerId: user.id,
        title: String(body.title || '').trim(),
        category: String(body.category || '').trim(),
        timeLimit: Number(body.timeLimit || 30),
        rules: String(body.rules || '').trim(),
        questions: (body.questions || []).map(question => ({
          id: id('question'),
          text: String(question.text || '').trim(),
          imageUrl: imageUrl(question.imageUrl),
          type: question.type === 'multiple' ? 'multiple' : 'single',
          options: (question.options || []).map(option => String(option).trim()).filter(Boolean),
          correctAnswers: (question.correctAnswers || []).map(Number),
          points: Number(question.points || 1)
        })).filter(question => question.text && question.options.length >= 2 && question.correctAnswers.length),
        createdAt: new Date().toISOString(),
        lastRunAt: null
      };

      if (!quiz.title || !quiz.category || quiz.questions.length === 0) {
        sendJson(response, 400, { error: 'Добавьте название, категорию и хотя бы один корректный вопрос' });
        return;
      }

      db.quizzes.push(quiz);
      writeDb(db);
      sendJson(response, 201, quiz);
      return;
    }

    if (request.method === 'POST' && url.pathname.startsWith('/api/quizzes/') && url.pathname.endsWith('/room')) {
      const user = requireUser(db, request, response);
      if (!user) {
        return;
      }

      const quizId = url.pathname.split('/')[3];
      const quiz = db.quizzes.find(item => item.id === quizId);
      if (!quiz || quiz.organizerId !== user.id) {
        sendJson(response, 404, { error: 'Квиз не найден' });
        return;
      }

      const room = createRoomState(quiz, user);
      rooms.set(room.code, room);
      room.participants.set(user.id, user);
      room.scores.set(user.id, 0);
      sendJson(response, 201, roomSnapshot(room));
      return;
    }

    sendJson(response, 404, { error: 'API метод не найден' });
  } catch (error) {
    sendJson(response, 500, { error: error.message });
  }
}

function serveStatic(request, response) {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const safePath = path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safePath === '/' ? 'index.html' : safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    response.writeHead(403);
    response.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      response.writeHead(404);
      response.end('Not found');
      return;
    }

    response.writeHead(200, { 'Content-Type': mimeTypes[path.extname(filePath)] || 'application/octet-stream' });
    response.end(content);
  });
}

const server = http.createServer((request, response) => {
  if (request.url.startsWith('/api/')) {
    handleApi(request, response);
    return;
  }

  serveStatic(request, response);
});

server.on('upgrade', (request, socket) => {
  if (request.url !== '/ws') {
    socket.destroy();
    return;
  }

  const key = request.headers['sec-websocket-key'];
  const acceptKey = crypto
    .createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');

  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey}`,
    '',
    ''
  ].join('\r\n'));

  sockets.add(socket);
  socket.on('data', buffer => {
    try {
      const message = decodeFrame(buffer);
      if (message) {
        handleWsMessage(socket, message);
      }
    } catch {
      send(socket, { type: 'error', message: 'Не удалось обработать WebSocket-сообщение' });
    }
  });
  socket.on('close', () => sockets.delete(socket));
  socket.on('error', () => sockets.delete(socket));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Quiz MVP запущен: http://localhost:${PORT}`);
});
