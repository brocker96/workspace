// Задачи — только владельцу (гостям раздел закрыт белым списком в access.js).
import * as T from '../lib/todo.js';

export function registerTodo(r) {
  r.get('/api/tasks', (ctx) => T.list({ doneBefore: ctx.query.get('doneBefore'), limit: ctx.query.get('limit') }));
  r.post('/api/tasks', (ctx) => T.create(ctx.body, { quick: !!ctx.body.quick }));
  r.post('/api/tasks/parse', (ctx) => T.parse(ctx.body.text));
  r.put('/api/tasks/digest', (ctx) => T.setDigest(ctx.body));
  r.post('/api/tasks/projects', (ctx) => T.addProject(ctx.body));
  r.put('/api/tasks/projects/:id', (ctx) => T.updateProject(ctx.params.id, ctx.body));
  r.del('/api/tasks/projects/:id', (ctx) => T.removeProject(ctx.params.id, { tasks: ctx.query.get('tasks') }));
  r.get('/api/tasks/:id', (ctx) => T.get(ctx.params.id));
  r.put('/api/tasks/:id', (ctx) => T.update(ctx.params.id, ctx.body));
  r.del('/api/tasks/:id', (ctx) => T.remove(ctx.params.id));
  r.post('/api/tasks/:id/snooze', (ctx) => T.snooze(ctx.params.id, ctx.body.what));
}
