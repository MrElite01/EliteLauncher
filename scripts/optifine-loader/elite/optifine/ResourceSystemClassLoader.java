package elite.optifine;

import java.io.File;
import java.net.URL;
import java.net.URLClassLoader;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Системный загрузчик классов для Forge 1.17+ с OptiFine.
 *
 * Forge исключает ванильный jar из classpath, а OptiFineTransformer читает
 * из него базовые (obfuscated) классы через ClassLoader.getSystemClassLoader().
 * Положить ванильный jar в обычный classpath нельзя: его классы перекроют
 * классы игрового модуля Forge (например, net.minecraft.client.main.Main).
 *
 * Этот загрузчик отдаёт ресурсы из дополнительного jar (свойство
 * elite.resource.classpath), но никогда не определяет из него классы:
 * загрузка классов всегда делегируется родителю — штатному загрузчику
 * classpath с библиотеками Forge.
 */
public final class ResourceSystemClassLoader extends URLClassLoader {
  public ResourceSystemClassLoader(ClassLoader parent) throws Exception {
    super(buildUrls(), parent);
  }

  private static URL[] buildUrls() throws Exception {
    String raw = System.getProperty("elite.resource.classpath", "");
    if (raw.isEmpty()) return new URL[0];
    String[] parts = raw.split(Pattern.quote(File.pathSeparator));
    List<URL> urls = new ArrayList<>(parts.length);
    for (String part : parts) {
      String value = part.trim();
      if (value.isEmpty()) continue;
      urls.add(new File(value).toURI().toURL());
    }
    return urls.toArray(new URL[0]);
  }

  @Override
  protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
    ClassLoader parent = getParent();
    if (parent == null) throw new ClassNotFoundException(name);
    Class<?> loaded = parent.loadClass(name);
    if (resolve) resolveClass(loaded);
    return loaded;
  }
}
