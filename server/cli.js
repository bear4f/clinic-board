// 命令行维护工具：在容器内运行
//   node server/cli.js reset-admin [账号]   重置管理员密码（打印新密码）
//   node server/cli.js backup [标签]        立即备份数据库
import { openDb, hashPw, randomPw } from './db.js';

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'reset-admin') {
  const db = openDb();
  const username = arg || process.env.ADMIN_USER || 'admin';
  const pw = randomPw();
  const u = db.prepare('SELECT id FROM users WHERE username=?').get(username);
  if (u) db.prepare("UPDATE users SET pass_hash=?, role='admin', active=1, must_change=1 WHERE id=?").run(hashPw(pw), u.id);
  else db.prepare("INSERT INTO users(username,name,role,pass_hash,must_change,created_at) VALUES(?,?,'admin',?,1,?)").run(username, '管理员', hashPw(pw), Date.now());
  db.prepare('DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE username=?)').run(username);
  db.prepare("INSERT INTO audit(ts,username,action,target,ip) VALUES(?,?,?,?,?)").run(Date.now(), 'cli', '命令行重置管理员密码', username, 'local');
  console.log(`管理员账号：${username}\n新密码：${pw}\n（首次登录需修改密码）`);
} else if (cmd === 'backup') {
  const { backup } = await import('./server.js');
  console.log('已备份：data/backups/' + backup((arg || 'manual').replace(/[^A-Za-z0-9_-]/g, '')));
} else {
  console.log('用法: node server/cli.js reset-admin [账号] | backup');
  process.exit(1);
}
