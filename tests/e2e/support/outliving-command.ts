export const OUTLIVES_THE_TERMINAL =
  process.platform === 'win32'
    ? { line: 'cmd //c "start /wait /min ping -n 600 127.0.0.1"', shows: 'ping' }
    : { line: 'nohup sleep 599 > /dev/null 2>&1', shows: 'sleep 599' };
