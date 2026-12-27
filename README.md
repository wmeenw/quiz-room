# QuizRoom

A real-time quiz for a group: the organizer opens a room, participants join with a 6-digit code, and everyone sees the same question at the same time. It is written in plain Node.js, HTML, CSS and JavaScript, with no frameworks or external libraries. The WebSocket protocol on the server is implemented by hand.

This was my practical project for VK Education (June 2026). The interface is in Russian.

[README in Russian](web%20app%20vk/README.md)

## Features

- Sign up and log in as an organizer or a participant
- Create quizzes with a time limit, rules, images, and single or multiple choice questions
- Open a room and join it with a code
- Show each question to everyone in the room at once, and accept answers only while time is left
- Count points, show a leaderboard and keep the history of finished quizzes

## Run it

You need Node.js (tested with version 24). There is nothing to install.

```bash
git clone https://github.com/wmeenw/quiz-room.git
cd "quiz-room/web app vk"
npm start
```

Open http://localhost:3000. To try a full game on one computer:

1. Sign up as an organizer ("Организатор"), create a quiz and open a room.
2. In a private window, sign up as a participant ("Участник") and enter the room code.
3. Start the quiz as the organizer and answer as the participant.

## How it works

- `server.js` has the HTTP API, the WebSocket handshake and frames, and the room logic.
- `public/` is the client: one page that talks to the API and redraws the room on every WebSocket message.
- Users, quizzes and history are kept in `data/db.json`. The server creates this file, and git ignores it.
- The data model is described in [docs/database-model.md](web%20app%20vk/docs/database-model.md) (in Russian).

## Security

- Passwords are hashed with scrypt and a random salt. Login tokens are stored only as hashes.
- Each login gives a new token, and the old one stops working.
- Text from users is escaped before it goes into the page, to prevent XSS.
- People in a room see each other's names, not emails.

`npm test` checks password and token storage, login, and what a room reveals.

## Limits

This is a learning project, not a production service. Rooms live in memory, so a restart closes them. All data is in one JSON file. The WebSocket code expects one whole message per network packet, which is enough for these short messages but not for a general library.

The security fixes, the tests and this README were made with [Claude Code](https://claude.com/claude-code).
