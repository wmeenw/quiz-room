const state = {
  token: localStorage.getItem('quizToken'),
  user: JSON.parse(localStorage.getItem('quizUser') || 'null'),
  socket: null,
  room: null,
  question: null
};

const elements = {
  currentUser: document.querySelector('#currentUser'),
  logoutBtn: document.querySelector('#logoutBtn'),
  authView: document.querySelector('#authView'),
  dashboardView: document.querySelector('#dashboardView'),
  roomView: document.querySelector('#roomView'),
  loginForm: document.querySelector('#loginForm'),
  registerForm: document.querySelector('#registerForm'),
  profileInfo: document.querySelector('#profileInfo'),
  organizerActions: document.querySelector('#organizerActions'),
  showCreateQuizBtn: document.querySelector('#showCreateQuizBtn'),
  createQuizView: document.querySelector('#createQuizView'),
  quizForm: document.querySelector('#quizForm'),
  addQuestionBtn: document.querySelector('#addQuestionBtn'),
  questionsContainer: document.querySelector('#questionsContainer'),
  quizList: document.querySelector('#quizList'),
  historyList: document.querySelector('#historyList'),
  joinRoomForm: document.querySelector('#joinRoomForm'),
  roomCode: document.querySelector('#roomCode'),
  roomTitle: document.querySelector('#roomTitle'),
  roomMeta: document.querySelector('#roomMeta'),
  questionBox: document.querySelector('#questionBox'),
  answerForm: document.querySelector('#answerForm'),
  answerOptions: document.querySelector('#answerOptions'),
  organizerRoomControls: document.querySelector('#organizerRoomControls'),
  startQuizBtn: document.querySelector('#startQuizBtn'),
  nextQuestionBtn: document.querySelector('#nextQuestionBtn'),
  participantsList: document.querySelector('#participantsList'),
  leaderboard: document.querySelector('#leaderboard'),
  backBtn: document.querySelector('#backBtn'),
  toast: document.querySelector('#toast')
};

// Имена, вопросы и названия пишут пользователи, поэтому в innerHTML они идут только через esc.
function esc(value) {
  const codes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value).replace(/[&<>"']/g, char => codes[char]);
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.remove('hidden');
  setTimeout(() => elements.toast.classList.add('hidden'), 3200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
      ...(options.headers || {})
    }
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'Ошибка запроса');
  }
  return data;
}

function setSession(data) {
  state.token = data.token;
  state.user = data.user;
  localStorage.setItem('quizToken', data.token);
  localStorage.setItem('quizUser', JSON.stringify(data.user));
  renderShell();
  loadDashboard();
}

function clearSession() {
  localStorage.removeItem('quizToken');
  localStorage.removeItem('quizUser');
  state.token = null;
  state.user = null;
  if (state.socket) {
    state.socket.close();
  }
  renderShell();
}

function renderShell() {
  const isLoggedIn = Boolean(state.user);
  elements.currentUser.textContent = isLoggedIn
    ? `${state.user.name} · ${state.user.role === 'organizer' ? 'организатор' : 'участник'}`
    : 'Гость';
  elements.logoutBtn.classList.toggle('hidden', !isLoggedIn);
  elements.authView.classList.toggle('hidden', isLoggedIn);
  elements.dashboardView.classList.toggle('hidden', !isLoggedIn);
  elements.roomView.classList.add('hidden');
}

function renderDashboard(data) {
  elements.profileInfo.textContent = `${data.user.email}. Роль: ${data.user.role === 'organizer' ? 'организатор' : 'участник'}.`;
  elements.organizerActions.classList.toggle('hidden', data.user.role !== 'organizer');

  elements.quizList.innerHTML = data.createdQuizzes.length
    ? data.createdQuizzes.map(quiz => `
      <div class="list-item">
        <strong>${esc(quiz.title)}</strong>
        <p class="muted">${esc(quiz.category)} · вопросов: ${quiz.questions.length} · ${quiz.timeLimit} сек.</p>
        <button data-create-room="${quiz.id}">Создать комнату</button>
        <button class="ghost" data-delete-quiz="${quiz.id}">Удалить</button>
      </div>
    `).join('')
    : '<p class="muted">Пока нет созданных квизов.</p>';

  elements.historyList.innerHTML = data.history.length
    ? data.history.map(item => `
      <div class="list-item">
        <strong>${esc(item.quizTitle)}</strong>
        <p class="muted">Комната ${item.roomCode} · ${new Date(item.endedAt).toLocaleString('ru-RU')}</p>
        <p>${item.leaderboard.map(row => `${esc(row.name)}: ${row.score}`).join(', ')}</p>
      </div>
    `).join('')
    : '<p class="muted">История появится после завершения квиза.</p>';
}

async function loadDashboard() {
  if (!state.token) {
    return;
  }
  try {
    const data = await api('/api/me');
    renderDashboard(data);
  } catch (error) {
    showToast(error.message);
    clearSession();
  }
}

function addQuestionCard() {
  const number = elements.questionsContainer.children.length + 1;
  const card = document.createElement('div');
  card.className = 'question-card';
  card.innerHTML = `
    <h3>Вопрос ${number}</h3>
    <div class="grid two">
      <label>Текст вопроса <input name="questionText" required placeholder="Что изображено на логотипе JavaScript?" /></label>
      <label>Ссылка на изображение <input name="imageUrl" placeholder="https://..." /></label>
      <label>Тип ответа
        <select name="type">
          <option value="single">Одиночный выбор</option>
          <option value="multiple">Множественный выбор</option>
        </select>
      </label>
      <label>Баллы <input name="points" type="number" min="1" value="1" /></label>
    </div>
    <label>Варианты ответа через точку с запятой
      <input name="options" required placeholder="JavaScript; Java; C++; Python" />
    </label>
    <label>Номера правильных ответов через запятую
      <input name="correctAnswers" required placeholder="1 или 1,3" />
    </label>
  `;
  elements.questionsContainer.appendChild(card);
}

function collectQuizForm(form) {
  const cards = [...elements.questionsContainer.querySelectorAll('.question-card')];
  return {
    title: form.title.value,
    category: form.category.value,
    timeLimit: Number(form.timeLimit.value),
    rules: form.rules.value,
    questions: cards.map(card => {
      const options = card.querySelector('[name="options"]').value.split(';').map(item => item.trim()).filter(Boolean);
      return {
        text: card.querySelector('[name="questionText"]').value,
        imageUrl: card.querySelector('[name="imageUrl"]').value,
        type: card.querySelector('[name="type"]').value,
        options,
        correctAnswers: card.querySelector('[name="correctAnswers"]').value
          .split(',')
          .map(item => Number(item.trim()) - 1)
          .filter(index => index >= 0),
        points: Number(card.querySelector('[name="points"]').value)
      };
    })
  };
}

function connectSocket() {
  if (state.socket && state.socket.readyState === WebSocket.OPEN) {
    return state.socket;
  }

  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  state.socket = new WebSocket(`${protocol}://${location.host}/ws`);

  state.socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.type === 'error') {
      showToast(message.message);
      return;
    }

    if (['room-state', 'question', 'finished'].includes(message.type)) {
      state.room = message.room;
      state.question = message.question;
      renderRoom();
    }

    if (message.type === 'answer-saved') {
      showToast('Ответ сохранён');
      elements.answerForm.classList.add('hidden');
    }
  });

  return state.socket;
}

function sendSocket(message) {
  const socket = connectSocket();
  const payload = JSON.stringify({ ...message, token: state.token });
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(payload);
  } else {
    socket.addEventListener('open', () => socket.send(payload), { once: true });
  }
}

function enterRoom(room) {
  state.room = room;
  elements.dashboardView.classList.add('hidden');
  elements.authView.classList.add('hidden');
  elements.roomView.classList.remove('hidden');
  sendSocket({ type: 'join-room', code: room.code });
  renderRoom();
}

function renderRoom() {
  const room = state.room;
  if (!room) {
    return;
  }

  const isOrganizer = state.user && state.user.id === room.organizerId;
  elements.roomCode.textContent = room.code;
  elements.roomTitle.textContent = room.quizTitle;
  elements.roomMeta.textContent = `Организатор: ${room.organizerName}. Статус: ${room.status}.`;

  elements.participantsList.innerHTML = room.participants
    .map(user => `<span class="chip">${esc(user.name)}</span>`)
    .join('');

  elements.leaderboard.innerHTML = room.leaderboard.length
    ? room.leaderboard.map(row => `<li><strong>${esc(row.name)}</strong> — ${row.score} балл.</li>`).join('')
    : '<li class="muted">Баллы появятся после ответов.</li>';

  elements.organizerRoomControls.classList.toggle('hidden', !isOrganizer);
  elements.startQuizBtn.classList.toggle('hidden', room.status !== 'waiting');
  elements.nextQuestionBtn.classList.toggle('hidden', room.status !== 'running');

  if (room.status === 'finished') {
    elements.questionBox.innerHTML = '<strong>Квиз завершён.</strong><p>Итоговый лидерборд сохранён в истории.</p>';
    elements.answerForm.classList.add('hidden');
    return;
  }

  if (!state.question) {
    elements.questionBox.textContent = 'Ожидание запуска квиза...';
    elements.answerForm.classList.add('hidden');
    return;
  }

  const question = state.question;
  elements.questionBox.innerHTML = `
    <p class="eyebrow">Вопрос ${question.index + 1} из ${question.total} · ${question.timeLimit} сек. · ответ до ${new Date(question.endsAt).toLocaleTimeString('ru-RU')}</p>
    <h3>${esc(question.text)}</h3>
    ${question.imageUrl ? `<img class="question-image" src="${esc(question.imageUrl)}" alt="Изображение к вопросу" />` : ''}
  `;

  elements.answerOptions.innerHTML = question.options.map((option, index) => `
    <label class="answer-option">
      <input type="${question.type === 'multiple' ? 'checkbox' : 'radio'}" name="answer" value="${index}" />
      <span>${esc(option)}</span>
    </label>
  `).join('');
  elements.answerForm.classList.toggle('hidden', isOrganizer);
}

document.querySelectorAll('[data-auth-tab]').forEach(button => {
  button.addEventListener('click', () => {
    document.querySelectorAll('[data-auth-tab]').forEach(tab => tab.classList.remove('active'));
    button.classList.add('active');
    const isLogin = button.dataset.authTab === 'login';
    elements.loginForm.classList.toggle('hidden', !isLogin);
    elements.registerForm.classList.toggle('hidden', isLogin);
  });
});

elements.loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const form = event.currentTarget;
    setSession(await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ email: form.email.value, password: form.password.value })
    }));
  } catch (error) {
    showToast(error.message);
  }
});

elements.registerForm.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const form = event.currentTarget;
    setSession(await api('/api/register', {
      method: 'POST',
      body: JSON.stringify({
        name: form.name.value,
        email: form.email.value,
        password: form.password.value,
        role: form.role.value
      })
    }));
  } catch (error) {
    showToast(error.message);
  }
});

elements.logoutBtn.addEventListener('click', clearSession);
elements.showCreateQuizBtn.addEventListener('click', () => {
  elements.createQuizView.classList.toggle('hidden');
  if (!elements.questionsContainer.children.length) {
    addQuestionCard();
  }
});
elements.addQuestionBtn.addEventListener('click', addQuestionCard);

elements.quizForm.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await api('/api/quizzes', {
      method: 'POST',
      body: JSON.stringify(collectQuizForm(form))
    });
    form.reset();
    elements.questionsContainer.innerHTML = '';
    elements.createQuizView.classList.add('hidden');
    showToast('Квиз сохранён');
    loadDashboard();
  } catch (error) {
    showToast(error.message);
  }
});

elements.quizList.addEventListener('click', async event => {
  const createButton = event.target.closest('[data-create-room]');
  const deleteButton = event.target.closest('[data-delete-quiz]');

  if (deleteButton) {
    try {
      await api(`/api/quizzes/${deleteButton.dataset.deleteQuiz}`, { method: 'DELETE' });
      showToast('Квиз удалён');
      loadDashboard();
    } catch (error) {
      showToast(error.message);
    }
    return;
  }

  if (!createButton) {
    return;
  }

  try {
    const room = await api(`/api/quizzes/${createButton.dataset.createRoom}/room`, { method: 'POST' });
    enterRoom(room);
  } catch (error) {
    showToast(error.message);
  }
});

elements.joinRoomForm.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  enterRoom({ code: form.code.value, participants: [], leaderboard: [], quizTitle: 'Подключение...' });
});

elements.startQuizBtn.addEventListener('click', () => sendSocket({ type: 'start-quiz', code: state.room.code }));
elements.nextQuestionBtn.addEventListener('click', () => sendSocket({ type: 'next-question', code: state.room.code }));
elements.backBtn.addEventListener('click', () => {
  elements.roomView.classList.add('hidden');
  elements.dashboardView.classList.remove('hidden');
  loadDashboard();
});

elements.answerForm.addEventListener('submit', event => {
  event.preventDefault();
  const selectedAnswers = [...elements.answerOptions.querySelectorAll('input:checked')].map(input => Number(input.value));
  if (!selectedAnswers.length) {
    showToast('Выберите хотя бы один ответ');
    return;
  }
  sendSocket({ type: 'answer', code: state.room.code, selectedAnswers });
});

renderShell();
if (state.token) {
  loadDashboard();
}
