# Модель базы данных MVP

В прототипе используется файловая база `data/db.json`. Это упрощает запуск: не нужно отдельно устанавливать PostgreSQL, SQLite или MongoDB.

## User

Пользователь системы.

| Поле | Тип | Описание |
| --- | --- | --- |
| `id` | string | Уникальный идентификатор пользователя |
| `name` | string | Имя пользователя |
| `email` | string | Почта для входа |
| `role` | string | Роль: `participant` или `organizer` |
| `passwordHash` | string | Соль и хеш пароля (scrypt) |
| `tokenHash` | string | Хеш токена входа (SHA-256) |
| `createdAt` | string | Дата регистрации |

## Quiz

Квиз, созданный организатором.

| Поле | Тип | Описание |
| --- | --- | --- |
| `id` | string | Уникальный идентификатор квиза |
| `organizerId` | string | Автор квиза |
| `title` | string | Название квиза |
| `category` | string | Категория вопросов |
| `timeLimit` | number | Время ответа на один вопрос |
| `rules` | string | Правила проведения |
| `questions` | Question[] | Список вопросов |
| `createdAt` | string | Дата создания |
| `lastRunAt` | string/null | Последний запуск |

## Question

Вопрос внутри квиза.

| Поле | Тип | Описание |
| --- | --- | --- |
| `id` | string | Уникальный идентификатор вопроса |
| `text` | string | Текст вопроса |
| `imageUrl` | string | Ссылка на изображение |
| `type` | string | Тип ответа: `single` или `multiple` |
| `options` | string[] | Варианты ответа |
| `correctAnswers` | number[] | Индексы правильных вариантов |
| `points` | number | Количество баллов |

## History

Запись о проведённом квизе.

| Поле | Тип | Описание |
| --- | --- | --- |
| `id` | string | Уникальный идентификатор записи |
| `quizId` | string | Идентификатор квиза |
| `quizTitle` | string | Название квиза |
| `organizerId` | string | Организатор |
| `roomCode` | string | Код комнаты |
| `startedAt` | string | Время запуска |
| `endedAt` | string | Время завершения |
| `leaderboard` | object[] | Итоговые результаты участников |

## Связи

- Один организатор может создать много квизов: `User 1 → N Quiz`.
- Один квиз содержит много вопросов: `Quiz 1 → N Question`.
- Один запуск квиза создаёт одну запись истории: `Quiz 1 → N History`.
- В истории сохраняются результаты нескольких участников.
