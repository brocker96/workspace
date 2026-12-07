// Поддельный PaperMC для тестов: API Fill v3 (версии, сборки, скачивание) и крошечный Java-«сервер Minecraft»,
// который читает server.properties и eula.txt, отвечает на пинг (Server List Ping) и понимает stop и crash.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export async function startFakePaper() {
  const JAVA = `import java.io.*; import java.net.*; import java.nio.file.*; import java.util.*;
  public class FakeMc {
    public static void main(String[] a) throws Exception {
      Properties p = new Properties();
      try (Reader r = Files.newBufferedReader(Path.of("server.properties"))) { p.load(r); }
      int port = Integer.parseInt(p.getProperty("server-port", "25565"));
      if (!Files.readString(Path.of("eula.txt")).contains("eula=true")) { System.out.println("EULA!"); System.exit(1); }
      ServerSocket ss = new ServerSocket(port);
      Thread t = new Thread(() -> { while (true) { try (Socket s = ss.accept()) { handle(s); } catch (Exception e) { if (ss.isClosed()) return; } } });
      t.setDaemon(true); t.start();
      System.out.println("Done (0.5s)! port=" + port + " xmx=" + Runtime.getRuntime().maxMemory() / 1048576 + " motd=" + p.getProperty("motd"));
      BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
      String line;
      while ((line = in.readLine()) != null) {
        line = line.trim();
        if (line.equals("stop")) { System.out.println("Stopping the server"); System.exit(0); }
        if (line.equals("crash")) System.exit(3);
        System.out.println("cmd: " + line);
      }
    }
    static int rv(DataInputStream in) throws IOException { int n = 0, sh = 0, b; do { b = in.readUnsignedByte(); n |= (b & 0x7f) << sh; sh += 7; } while ((b & 0x80) != 0); return n; }
    static void wv(ByteArrayOutputStream o, int v) { while (true) { if ((v & ~0x7f) == 0) { o.write(v); return; } o.write((v & 0x7f) | 0x80); v >>>= 7; } }
    static void handle(Socket s) throws IOException {
      DataInputStream in = new DataInputStream(s.getInputStream());
      int len = rv(in); in.readFully(new byte[len]);
      len = rv(in); in.readFully(new byte[len]);
      byte[] js = "{\\"version\\":{\\"name\\":\\"Fake 26.1\\",\\"protocol\\":1},\\"players\\":{\\"max\\":20,\\"online\\":2,\\"sample\\":[{\\"name\\":\\"Steve\\",\\"id\\":\\"0\\"},{\\"name\\":\\"Alex\\",\\"id\\":\\"1\\"}]},\\"description\\":{\\"text\\":\\"§aПривет\\"}}".getBytes("UTF-8");
      ByteArrayOutputStream body = new ByteArrayOutputStream(); wv(body, 0); wv(body, js.length); body.write(js);
      ByteArrayOutputStream pk = new ByteArrayOutputStream(); wv(pk, body.size()); body.writeTo(pk);
      s.getOutputStream().write(pk.toByteArray()); s.getOutputStream().flush();
    }
  }
  `;
  const BUILD = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-fakemc-'));
  fs.writeFileSync(path.join(BUILD, 'FakeMc.java'), JAVA);
  execFileSync('javac', ['--release', '21', '-encoding', 'UTF-8', 'FakeMc.java'], { cwd: BUILD });
  execFileSync('jar', ['--create', '--file', 'server.jar', '--main-class', 'FakeMc', 'FakeMc.class'], { cwd: BUILD });
  const JAR = fs.readFileSync(path.join(BUILD, 'server.jar'));

  /* ---------- поддельный PaperMC Fill v3 ---------- */
  let MOCK = '';
  const mock = http.createServer((req, res) => {
    const send = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (!/Workspace/.test(req.headers['user-agent'] || '')) { res.writeHead(400); return res.end('need UA'); }
    if (req.url === '/v3/projects/paper') return send({ project: { id: 'paper' }, versions: { '1.21': ['1.21.4', '1.21.10', '1.21.4-pre1'], '26.1': ['26.1'] } });
    if (req.url === '/v3/projects/paper/versions/26.1') return send({ version: { id: '26.1', java: { version: { minimum: 21 } } } });
    if (req.url === '/v3/projects/paper/versions/26.1/builds') return send([{ id: 7, channel: 'STABLE', downloads: { 'server:default': { name: 'paper-26.1-7.jar', size: JAR.length, checksums: { sha256: crypto.createHash('sha256').update(JAR).digest('hex') }, url: MOCK + '/dl/paper.jar' } } }, { id: 8, channel: 'ALPHA', downloads: {} }]);
    if (req.url === '/dl/paper.jar') { res.writeHead(200, { 'content-length': JAR.length }); return res.end(JAR); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  MOCK = 'http://127.0.0.1:' + mock.address().port;


  return { url: MOCK, close: () => { mock.close(); fs.rmSync(BUILD, { recursive: true, force: true }); } };
}
