# Slotcast

Публикация в TikTok по расписанию из ИИ-консоли (Claude Code, Codex, …) по соглашению о файлах. Спецификация — [SPEC.md](SPEC.md).

```
npm install
node bin/slotcast.js check          # из папки проекта с slotcast.toml
npm test
```

Сейчас готово: `check` (офлайн). Дальше: сервер (OAuth TikTok, токены, очередь), `schedule`/`queue`/`cancel`, агент, MCP.
