# Inherited open-file-description locks: never lock a path opened by a helper.
# The Node owner retains fd 3's open description between these bounded calls.
require 'json'
limit = 4 * 1024 * 1024
raw = STDIN.read(limit + 1)
raise 'request bound' if raw.bytesize > limit
request = JSON.parse(raw)
raise 'protocol' unless request.keys.sort == %w[action argv identity input path timeout]
raise 'action' unless %w[shared exclusive unlock execute].include?(request['action'])
lease = File.for_fd(3, 'r', autoclose: false)
identity = lambda { |s| [s.dev, s.ino, s.mode, s.uid, s.gid] }
check = lambda do
  st = lease.stat
  raise 'lease type' unless st.directory?
  raise 'lease alias' unless File.realpath(request['path']) == request['path']
  raise 'lease replaced' unless identity.call(st) == request['identity'] && identity.call(File.lstat(request['path'])) == request['identity']
end
check.call
timeout = request['timeout']
raise 'timeout' unless timeout.is_a?(Integer) && timeout > 0 && timeout <= 60000
clock = lambda { Process.clock_gettime(Process::CLOCK_MONOTONIC) }
deadline = clock.call + timeout / 1000.0
action = request['action']
if action != 'execute'
  raise 'lock payload' unless request['argv'].nil? && request['input'].nil?
  operation = {'shared' => File::LOCK_SH, 'exclusive' => File::LOCK_EX, 'unlock' => File::LOCK_UN}.fetch(action)
  until lease.flock(operation | File::LOCK_NB)
    raise 'lock deadline' if clock.call >= deadline
    sleep 0.005
  end
  check.call
  STDOUT.write(JSON.generate({'action' => action, 'identity' => request['identity']}))
  exit
end
argv = request['argv']
raise 'command' unless argv.is_a?(Array) && argv.all? { |s| s.is_a?(String) && !s.include?("\0") } && argv.length <= 32
raise 'command' unless (argv[0] == '/usr/bin/hdiutil' && %w[create attach detach info].include?(argv[1])) ||
  (argv == ['/usr/bin/plutil', '-convert', 'json', '-o', '-', '-'])
# The supervisor is detached from the caller's group. Parent death cannot close
# its lease while a command is still running. A private pipe also guards death
# of this supervisor; the group leader stays alive until final group cleanup.
out_r, out_w = IO.pipe
err_r, err_w = IO.pipe
status_r, status_w = IO.pipe
life_r, life_w = IO.pipe
input_r, input_w = IO.pipe
leader = fork do
  Process.setpgid(0, 0)
  [out_r, err_r, status_r, life_w, input_w].each(&:close)
  stopping = false
  stop = lambda do
    unless stopping
      stopping = true
      Process.kill('KILL', -Process.pid)
    end
  end
  # EOF is capability revocation, not a PID lookup. Keep the leader alive while
  # checking the pipe, even after the direct command has reported its result.
  Thread.new { life_r.read; stop.call }
  begin
    pid = Process.spawn(*argv, :in => input_r, :out => out_w, :err => err_w, 3 => lease, :close_others => true)
    [input_r, out_w, err_w].each(&:close)
    _, status = Process.waitpid2(pid)
    status_w.write(JSON.generate({'exit' => status.exitstatus, 'signal' => status.termsig}))
    status_w.close
    sleep
  rescue Exception
    stop.call
  end
end
[out_w, err_w, status_w, life_r, input_r].each(&:close)
# Input can exceed pipe capacity. Feed it independently of output collection.
feeder = Thread.new do
  begin
    input_w.write(request['input'] || '')
  rescue Errno::EPIPE
  ensure
    input_w.close
  end
end
buffers = {out_r => ''.b, err_r => ''.b, status_r => ''.b}
status = nil
begin
  until buffers.keys.all?(&:closed?)
    raise 'command deadline' if clock.call >= deadline
    readers = buffers.keys.reject(&:closed?)
    ready = IO.select(readers, nil, nil, [deadline - clock.call, 0].max)
    next unless ready
    ready[0].each do |io|
      chunk = io.read_nonblock(16384, exception: false)
      next if chunk == :wait_readable
      if chunk.nil?
        io.close
      else
        buffers[io] << chunk
        raise 'command output bound' if buffers.values.sum(&:bytesize) > 1024 * 1024
      end
    end
    # Revoke descendants once status arrives, then drain the complete bounded
    # stdout/stderr streams. Status and output pipes have no ordering guarantee.
    if status_r.closed? && !buffers[status_r].empty?
      unless status
        status = JSON.parse(buffers[status_r])
        life_w.close
      end
    end
  end
ensure
  life_w.close unless life_w.closed?
  # Revocation makes the live leader kill its own group. It may already be a
  # zombie here (group signaling can then raise EPERM on this host). Wait for
  # that cleanup; do not race it with another numeric process-group lookup.
  Process.waitpid(leader)
  feeder.join(0.1)
  buffers.keys.each { |io| io.close unless io.closed? }
end
raise 'missing command status' unless status
check.call
STDOUT.write(JSON.generate({'action' => action, 'identity' => request['identity'],
  'exit' => status['exit'], 'signal' => status['signal'], 'stdout' => [buffers[out_r]].pack('m0'), 'stderr' => [buffers[err_r]].pack('m0')}))
