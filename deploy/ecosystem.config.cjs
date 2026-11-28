module.exports = {
  apps: [{
    name: 'sherz',
    script: 'server.js',
    cwd: '/opt/sherz',
    instances: 1,                 // voice sessions live in memory: one process
    exec_mode: 'fork',
    max_memory_restart: '900M',
    node_args: '--env-file=.env',  // nothing in the project loads .env by itself, so Node reads /opt/sherz/.env at start
    env: { NODE_ENV: 'production' },
    out_file: '/var/log/sherz/out.log',
    error_file: '/var/log/sherz/err.log',
    time: true,
  }],
};
