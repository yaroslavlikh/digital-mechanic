# Цифровой механик

React-интерфейс подключён к Python-агенту с LangChain tools. ML, гибридный RAG с графом и ТОиР вызываются через `server/agent`; при недостатке контекста агент запрашивает уточнение и повторяет поиск с CRAG-контекстом. Отправка заявки требует явного подтверждения.

## Запуск

```bash
python3 -m venv .venv
.venv/bin/pip install -r server/mock/requirements.txt -r server/agent/requirements.txt
npm install
```

В отдельных терминалах из каталога `mechanic-app`:

```bash
.venv/bin/uvicorn mock_ml.app:app --app-dir server/mock --port 8001
.venv/bin/uvicorn mock_toir.app:app --app-dir server/mock --port 8002
.venv/bin/uvicorn server.agent.app:app --port 8003
npm run dev
```

По умолчанию UI обращается к Python-агенту на `127.0.0.1:8003`; адрес меняется через `VITE_AGENT_URL`. Агент использует `VITE_ML_URL` и `VITE_TOIR_URL` для вызова внешних инструментов. Без `OPENROUTER_API_KEY` работает детерминированный оркестратор инструментов; при наличии ключа `build_model_agent()` создаёт LangChain tool-calling agent с выбранной `AGENT_MODEL`.

## Проверки

```bash
npx tsx --test tests/graph.test.ts
.venv/bin/pytest -q server/agent/tests server/mock/tests
npm run build
npx playwright test
```

Для E2E должны быть запущены все три сервиса и интерфейс на порту 7100.

## Сценарии

Механик получает результат ML, видит предполагаемое отклонение и источники, задаёт вопросы и подтверждает черновик заявки. Главный механик фильтрует готовые ТС, плановый контроль и карантин, открывает месячную динамику anomaly score и переходит к проверке конкретной машины.

Журнал привязан к машине и сессии. Он хранит ответ ML, вопросы, фрагменты руководств, подтверждённые поля заявки и ответ ТОиР. Итоги фактических проверок и заявки сохраняются в браузере.
