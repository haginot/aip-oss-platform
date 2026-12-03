# Authenticated source is passed as -e bytes. FD 3 is the only directory input.
io = nil
directory = nil
close_directory = nil
begin
  io = IO.for_fd(3, autoclose: true)
  require 'fiddle'
  require 'json'
  raise 'Darwin64 ABI required' unless RUBY_PLATFORM.include?('darwin') &&
    Fiddle::SIZEOF_VOIDP == 8 && Fiddle::SIZEOF_LONG == 8 && [1].pack('I').bytes.first == 1
  fields = %w[dev ino mode uid gid]
  sample = lambda do
    st = io.stat
    raise 'directory type changed' unless st.directory?
    Hash[(fields + ['blocks']).map { |key| [key, st.public_send(key)] }]
  end
  expected = JSON.parse(STDIN.read(4097))
  before = sample.call
  raise 'inherited directory identity/device/ownership mismatch' unless
    fields.all? { |key| before[key] == expected[key] }
  libc = Fiddle::Handle::DEFAULT
  function = lambda { |name, args, result| Fiddle::Function.new(libc[name], args, result) }
  # Darwin x86_64 has both the legacy and INODE64 interfaces. arm64 has only
  # the 64-bit ABI. Never interpret the legacy 32-bit dirent layout as Darwin64.
  raise 'unsupported Darwin architecture' unless ['arm64', 'x64'].include?(DIRECTORY_ARCH)
  suffix = DIRECTORY_ARCH == 'x64' ? '$INODE64' : ''
  symbol = 'readdir' + suffix
  open_directory = function.call('fdopendir' + suffix, [Fiddle::TYPE_INT], Fiddle::TYPE_VOIDP)
  read_directory = function.call(symbol, [Fiddle::TYPE_VOIDP], Fiddle::TYPE_VOIDP)
  close_directory = function.call('closedir', [Fiddle::TYPE_VOIDP], Fiddle::TYPE_INT)
  errno_address = function.call('__error', [], Fiddle::TYPE_VOIDP)
  directory = open_directory.call(3)
  raise 'fdopendir failed' if directory.to_i == 0
  io.autoclose = false # closedir now exclusively owns FD 3.
  names = []
  size = 0
  records = 0
  loop do
    errno = Fiddle::Pointer.new(errno_address.call)
    errno[0, 4] = [0].pack('i')
    entry = read_directory.call(directory)
    if entry.to_i == 0
      raise 'readdir failed' unless errno[0, 4].unpack('i').first == 0
      break
    end
    records += 1
    raise 'directory count bound' if records > 65538
    header = entry[0, 21]
    reclen, namlen = header[16, 4].unpack('S<S<')
    raise 'Darwin64 dirent bounds' unless reclen >= 24 && reclen <= 1048 &&
      reclen % 4 == 0 && namlen > 0 && namlen < 1024 && 21 + namlen + 1 <= reclen
    raw = entry[21, namlen + 1]
    raise 'invalid dirent name bytes' unless raw.getbyte(namlen) == 0
    name = raw[0, namlen]
    raise 'unsafe dirent name' if name.include?("\0") || name.include?('/')
    next if name == '.' || name == '..'
    encoded = [name].pack('m0')
    size += encoded.bytesize + 4
    raise 'directory output bound' if names.length >= 65536 || size > 2 * 1024 * 1024
    names << encoded
  end
  after = sample.call
  raise 'inherited directory changed' unless fields.all? { |key| after[key] == expected[key] }
  result = close_directory.call(directory)
  directory = nil
  raise 'closedir failed' unless result == 0
  STDOUT.write(JSON.generate({names: names, samples: [before, after]}))
ensure
  if directory && directory.to_i != 0
    close_directory.call(directory)
  elsif io && io.autoclose?
    io.close
  end
end
