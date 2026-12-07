// Мастер новых проектов: плагины Minecraft (Paper, Spigot, Velocity) на Maven — как в IntelliJ «Minecraft Development».
// Версии API берём из репозиториев PaperMC/Spigot (кэш на час), при недоступности — запасные.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { real, norm } from './files.js';
import { fail } from './http.js';

const PAPER_REPO = 'https://repo.papermc.io/repository/maven-public/';
const SPIGOT_REPO = 'https://hub.spigotmc.org/nexus/content/repositories/snapshots/';
const FALLBACK = {
  paper: [{ v: '26.3.build.273-stable', label: '26.3', java: 25 }, { v: '1.21.11-R0.1-SNAPSHOT', label: '1.21.11', java: 21 }],
  spigot: [{ v: '1.21.11-R0.1-SNAPSHOT', label: '1.21.11', java: 21 }],
  velocity: [{ v: '4.3.1', label: '4.3.1', java: 25 }, { v: '3.4.0-SNAPSHOT', label: '3.4', java: 21 }],
};
let cache = null, cacheAt = 0;

async function meta(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const xml = await r.text();
  return [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]);
}
const cmpV = (a, b) => { const x = a.split(/[.-]/).map(Number), y = b.split(/[.-]/).map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
/** Java для версии API: новая нумерация (26.x) и Velocity 4 — Java 25, остальное — 21 */
const javaFor = (platform, v) => (platform === 'velocity' ? (+v.split('.')[0] >= 4 ? 25 : 21) : (+v.split('.')[0] >= 26 ? 25 : 21));

export async function versions() {
  if (cache && Date.now() - cacheAt < 3600e3) return cache;
  const out = { paper: FALLBACK.paper, spigot: FALLBACK.spigot, velocity: FALLBACK.velocity, live: [] };
  await Promise.all([
    meta(PAPER_REPO + 'io/papermc/paper/paper-api/maven-metadata.xml').then((list) => {
      const best = new Map();
      for (const v of list) {
        const m = /^(\d+\.\d+(?:\.\d+)?)\.build\.(\d+)-stable$/.exec(v);
        if (m && (!best.has(m[1]) || +m[2] > best.get(m[1]).b)) best.set(m[1], { v, b: +m[2] });
      }
      const fresh = [...best.entries()].sort((a, b) => cmpV(b[0], a[0])).slice(0, 6).map(([label, x]) => ({ v: x.v, label, java: javaFor('paper', label) }));
      const old = list.filter((v) => /^1\.\d+(\.\d+)?-R0\.1-SNAPSHOT$/.test(v)).sort((a, b) => cmpV(b, a)).slice(0, 4).map((v) => ({ v, label: v.replace('-R0.1-SNAPSHOT', ''), java: javaFor('paper', v) }));
      if (fresh.length || old.length) { out.paper = [...fresh, ...old]; out.live.push('paper'); }
    }).catch(() => {}),
    meta(SPIGOT_REPO + 'org/spigotmc/spigot-api/maven-metadata.xml').then((list) => {
      const vs = list.filter((v) => /-R0\.1-SNAPSHOT$/.test(v) && !/pre|rc/.test(v)).sort((a, b) => cmpV(b, a)).slice(0, 6);
      if (vs.length) { out.spigot = vs.map((v) => ({ v, label: v.replace('-R0.1-SNAPSHOT', ''), java: javaFor('spigot', v) })); out.live.push('spigot'); }
    }).catch(() => {}),
    meta(PAPER_REPO + 'com/velocitypowered/velocity-api/maven-metadata.xml').then((list) => {
      const rel = list.filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort((a, b) => cmpV(b, a)).slice(0, 3);
      const snap = list.filter((v) => /^3\.\d+\.\d+-SNAPSHOT$/.test(v)).sort((a, b) => cmpV(b, a)).slice(0, 1);
      if (rel.length) { out.velocity = [...rel, ...snap].map((v) => ({ v, label: v.replace('-SNAPSHOT', ''), java: javaFor('velocity', v) })); out.live.push('velocity'); }
    }).catch(() => {}),
  ]);
  cache = out; cacheAt = Date.now();
  return out;
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const yq = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const jstr = (s) => JSON.stringify(String(s));

function pom(o) {
  const repo = o.platform === 'spigot' ? { id: 'spigotmc-repo', url: SPIGOT_REPO } : { id: 'papermc', url: PAPER_REPO };
  const dep = o.platform === 'paper' ? ['io.papermc.paper', 'paper-api'] : o.platform === 'spigot' ? ['org.spigotmc', 'spigot-api'] : ['com.velocitypowered', 'velocity-api'];
  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>

    <groupId>${xmlEsc(o.group)}</groupId>
    <artifactId>${xmlEsc(o.artifact)}</artifactId>
    <version>${xmlEsc(o.pversion)}</version>
    <packaging>jar</packaging>

    <name>${xmlEsc(o.name)}</name>
    <description>${xmlEsc(o.description)}</description>

    <properties>
        <java.version>${o.java}</java.version>
        <maven.compiler.release>\${java.version}</maven.compiler.release>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    </properties>

    <repositories>
        <repository>
            <id>${repo.id}</id>
            <url>${repo.url}</url>
        </repository>
    </repositories>

    <dependencies>
        <dependency>
            <groupId>${dep[0]}</groupId>
            <artifactId>${dep[1]}</artifactId>
            <version>${xmlEsc(o.version)}</version>
            <scope>provided</scope>
        </dependency>
    </dependencies>

    <build>
        <finalName>\${project.name}-\${project.version}</finalName>
        <plugins>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-compiler-plugin</artifactId>
                <version>3.14.0</version>
                <configuration>
                    <release>\${java.version}</release>${o.platform === 'velocity' ? `
                    <annotationProcessorPaths>
                        <path>
                            <groupId>${dep[0]}</groupId>
                            <artifactId>${dep[1]}</artifactId>
                            <version>${xmlEsc(o.version)}</version>
                        </path>
                    </annotationProcessorPaths>` : ''}
                </configuration>
            </plugin>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-shade-plugin</artifactId>
                <version>3.6.0</version>
                <executions>
                    <execution>
                        <phase>package</phase>
                        <goals><goal>shade</goal></goals>
                        <configuration>
                            <createDependencyReducedPom>false</createDependencyReducedPom>
                        </configuration>
                    </execution>
                </executions>
            </plugin>
        </plugins>
        <resources>
            <resource>
                <directory>src/main/resources</directory>
                <filtering>true</filtering>
            </resource>
        </resources>
    </build>
</project>
`;
}

function bukkitFiles(o) {
  const pkg = o.pkg, P = pkg.replace(/\./g, '/');
  const paper = o.platform === 'paper';
  const f = {};
  f[`src/main/java/${P}/${o.main}.java`] = `package ${pkg};

${o.command ? `import ${pkg}.commands.HelloCommand;\n` : ''}${o.listener ? `import ${pkg}.listeners.JoinListener;\n` : ''}import org.bukkit.plugin.java.JavaPlugin;

public final class ${o.main} extends JavaPlugin {

    @Override
    public void onEnable() {
${o.config ? `        saveDefaultConfig();\n` : ''}${o.command ? `        HelloCommand hello = new HelloCommand(this);
        getCommand("hello").setExecutor(hello);
        getCommand("hello").setTabCompleter(hello);
` : ''}${o.listener ? `        getServer().getPluginManager().registerEvents(new JoinListener(this), this);\n` : ''}        getLogger().info(${jstr(o.name + ' включён!')});
    }

    @Override
    public void onDisable() {
        getLogger().info(${jstr(o.name + ' выключен.')});
    }
}
`;
  if (o.command) f[`src/main/java/${P}/commands/HelloCommand.java`] = `package ${pkg}.commands;

import ${pkg}.${o.main};
${paper ? 'import net.kyori.adventure.text.Component;\nimport net.kyori.adventure.text.format.NamedTextColor;\n' : 'import org.bukkit.ChatColor;\n'}import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Player;

import java.util.List;

/** /hello [игрок] — пример команды с подсказками по Tab */
public final class HelloCommand implements CommandExecutor, TabCompleter {

    private final ${o.main} plugin;

    public HelloCommand(${o.main} plugin) {
        this.plugin = plugin;
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        String who = args.length > 0 ? args[0] : sender.getName();
${o.config ? `        String text = plugin.getConfig().getString("messages.hello", "Привет, %name%!").replace("%name%", who);\n` : `        String text = "Привет, " + who + "!";\n`}        sender.sendMessage(${paper ? 'Component.text(text, NamedTextColor.GREEN)' : 'ChatColor.GREEN + text'});
        if (sender instanceof Player player) {
            player.playSound(player.getLocation(), org.bukkit.Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 1f, 1f);
        }
        return true;
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if (args.length == 1) {
            return plugin.getServer().getOnlinePlayers().stream()
                    .map(Player::getName)
                    .filter(n -> n.toLowerCase().startsWith(args[0].toLowerCase()))
                    .toList();
        }
        return List.of();
    }
}
`;
  if (o.listener) f[`src/main/java/${P}/listeners/JoinListener.java`] = `package ${pkg}.listeners;

import ${pkg}.${o.main};
${paper ? 'import net.kyori.adventure.text.Component;\nimport net.kyori.adventure.text.format.NamedTextColor;\n' : 'import org.bukkit.ChatColor;\n'}import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/** пример слушателя событий: приветствие при входе */
public final class JoinListener implements Listener {

    private final ${o.main} plugin;

    public JoinListener(${o.main} plugin) {
        this.plugin = plugin;
    }

    @EventHandler
    public void onJoin(PlayerJoinEvent event) {
${o.config ? `        if (!plugin.getConfig().getBoolean("welcome.enabled", true)) return;\n        String text = plugin.getConfig().getString("welcome.message", "Добро пожаловать!");\n` : `        String text = "Добро пожаловать!";\n`}        event.getPlayer().sendMessage(${paper ? 'Component.text(text, NamedTextColor.GOLD)' : 'ChatColor.GOLD + text'});
    }
}
`;
  const api = o.platform === 'paper' ? (/^\d+\.\d+/.exec(o.version) || ['1.21'])[0].replace(/^(1\.\d+).*/, '$1') : (/^1\.\d+/.exec(o.version) || ['1.21'])[0];
  f['src/main/resources/plugin.yml'] = `name: ${o.name}
version: '\${project.version}'
main: ${pkg}.${o.main}
api-version: ${yq(api)}
${o.author ? `authors: [${yq(o.author)}]\n` : ''}${o.description ? `description: ${yq(o.description)}\n` : ''}${o.command ? `commands:
  hello:
    description: Поздороваться
    usage: /<command> [игрок]
    permission: ${o.artifact.toLowerCase()}.hello
permissions:
  ${o.artifact.toLowerCase()}.hello:
    description: Доступ к /hello
    default: true
` : ''}`;
  if (o.config) f['src/main/resources/config.yml'] = `# Настройки ${o.name}
messages:
  hello: 'Привет, %name%!'
welcome:
  enabled: true
  message: 'Добро пожаловать на сервер!'
`;
  return f;
}

function velocityFiles(o) {
  const pkg = o.pkg, P = pkg.replace(/\./g, '/');
  const id = o.artifact.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z]+/, '') || 'plugin';
  const f = {};
  f[`src/main/java/${P}/${o.main}.java`] = `package ${pkg};

import com.google.inject.Inject;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.proxy.ProxyInitializeEvent;
${o.listener ? 'import com.velocitypowered.api.event.connection.PostLoginEvent;\n' : ''}${o.command ? 'import com.velocitypowered.api.command.CommandMeta;\nimport com.velocitypowered.api.command.SimpleCommand;\n' : ''}import com.velocitypowered.api.plugin.Plugin;
import com.velocitypowered.api.proxy.ProxyServer;
${o.command || o.listener ? 'import net.kyori.adventure.text.Component;\nimport net.kyori.adventure.text.format.NamedTextColor;\n' : ''}import org.slf4j.Logger;

@Plugin(
        id = ${jstr(id)},
        name = ${jstr(o.name)},
        version = ${jstr(o.pversion)},
        description = ${jstr(o.description || '')},
        authors = {${o.author ? jstr(o.author) : ''}}
)
public final class ${o.main} {

    private final ProxyServer server;
    private final Logger logger;

    @Inject
    public ${o.main}(ProxyServer server, Logger logger) {
        this.server = server;
        this.logger = logger;
    }

    @Subscribe
    public void onProxyInitialize(ProxyInitializeEvent event) {
${o.command ? `        CommandMeta meta = server.getCommandManager().metaBuilder("hello").plugin(this).build();
        server.getCommandManager().register(meta, (SimpleCommand) invocation ->
                invocation.source().sendMessage(Component.text("Привет с прокси!", NamedTextColor.GREEN)));
` : ''}        logger.info(${jstr(o.name + ' включён!')});
    }
${o.listener ? `
    @Subscribe
    public void onLogin(PostLoginEvent event) {
        event.getPlayer().sendMessage(Component.text("Добро пожаловать!", NamedTextColor.GOLD));
    }
` : ''}}
`;
  return f;
}

/** создать проект плагина в папке parent */
export async function create(b) {
  const platform = ['paper', 'spigot', 'velocity'].includes(b.platform) ? b.platform : fail(400, 'Неизвестная платформа');
  const name = String(b.name || '').trim();
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) fail(400, 'Имя плагина: латиница, цифры, - и _, начинается с буквы');
  const group = String(b.group || 'me.dev').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(group)) fail(400, 'Группа как Java-пакет, например me.brocker');
  const artifact = name.toLowerCase();
  const pkg = group + '.' + artifact.replace(/[^a-z0-9_]/g, '');
  const main = String(b.main || '').trim() || name.replace(/[-_]+(.)/g, (_, c) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase());
  if (!/^[A-Z][A-Za-z0-9_]{0,63}$/.test(main)) fail(400, 'Главный класс: с большой буквы, латиница и цифры');
  const version = String(b.version || '').trim() || FALLBACK[platform][0].v;
  if (!/^[\w.+-]{1,64}$/.test(version)) fail(400, 'Странная версия API');
  const o = {
    platform, name, group, artifact, pkg, main, version,
    pversion: /^[\w.+-]{1,32}$/.test(String(b.pversion || '')) ? String(b.pversion) : '1.0.0',
    java: [17, 21, 25].includes(+b.java) ? +b.java : javaFor(platform, version),
    author: String(b.author || '').trim().slice(0, 60), description: String(b.description || '').trim().slice(0, 200),
    command: b.command !== false, listener: b.listener !== false, config: platform !== 'velocity' && b.config !== false,
  };
  const parent = await real(b.path || '/');
  const root = path.join(parent, name);
  try { await fsp.access(root); fail(409, 'Папка ' + name + ' уже есть'); } catch (e) { if (e.status) throw e; }
  const files = {
    'pom.xml': pom(o),
    '.gitignore': 'target/\n.idea/\n*.iml\n.classpath\n.project\n.settings/\n.factorypath\nbin/\n',
    'README.md': `# ${o.name}\n\n${o.description || 'Плагин для ' + (platform === 'velocity' ? 'Velocity' : platform === 'paper' ? 'Paper' : 'Spigot')}.\n\n- Сборка: \`mvn package\` → \`target/${o.name}-${o.pversion}.jar\`\n- API: ${platform} ${o.version}, Java ${o.java}\n`,
    ...(platform === 'velocity' ? velocityFiles(o) : bukkitFiles(o)),
  };
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, text);
  }
  const out = norm(path.posix.join(norm(b.path || '/'), name));
  return { path: out, main: path.posix.join(out, Object.keys(files).find((k) => k.endsWith('/' + main + '.java'))), files: Object.keys(files).length };
}
