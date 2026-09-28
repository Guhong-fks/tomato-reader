package com.tomato.reader;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.text.Html;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserFactory;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** Minimal offline reader: import an EPUB/TXT, read chapters, and restore chapter position. */
public final class MainActivity extends Activity {
    private static final int PICK_BOOK = 10;
    private LinearLayout root;
    private List<Chapter> chapters = new ArrayList<>();
    private String currentBookId;
    private String currentBookTitle;
    private int currentChapter;
    private TextView chapterBody;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        showLibrary();
    }

    private void showLibrary() {
        root = column();
        root.addView(title("番茄阅读器"));
        root.addView(button("导入 EPUB / TXT", v -> pickBook()));
        JSONArray books = readBooks();
        if (books.length() == 0) {
            root.addView(label("书架为空。导入已有 EPUB 或 TXT 文件即可离线阅读。"));
        }
        for (int i = 0; i < books.length(); i++) {
            JSONObject item = books.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("id");
            String name = item.optString("title", "未命名书籍");
            root.addView(button(name, v -> openBook(id)));
        }
        setContentView(root);
    }

    private void pickBook() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/epub+zip", "application/zip", "text/plain"});
        startActivityForResult(intent, PICK_BOOK);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_BOOK || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        try {
            String displayName = queryDisplayName(uri);
            String lower = displayName.toLowerCase();
            boolean epub = lower.endsWith(".epub");
            if (!epub && !lower.endsWith(".txt")) throw new Exception("目前支持 EPUB 和 TXT 文件");

            String id = UUID.randomUUID().toString();
            File target = new File(getFilesDir(), id + (epub ? ".epub" : ".txt"));
            try (InputStream in = getContentResolver().openInputStream(uri);
                 FileOutputStream out = new FileOutputStream(target)) {
                if (in == null) throw new Exception("无法读取所选文件");
                byte[] buffer = new byte[16 * 1024];
                int count;
                while ((count = in.read(buffer)) >= 0) out.write(buffer, 0, count);
            }

            String title = epub ? EpubBook.readTitle(target) : stripExtension(displayName);
            JSONArray books = readBooks();
            JSONObject book = new JSONObject();
            book.put("id", id);
            book.put("title", title.isEmpty() ? stripExtension(displayName) : title);
            book.put("file", target.getName());
            book.put("epub", epub);
            books.put(book);
            getPreferences(0).edit().putString("books", books.toString()).apply();
            Toast.makeText(this, "已加入书架", Toast.LENGTH_SHORT).show();
            openBook(id);
        } catch (Exception e) {
            Toast.makeText(this, "导入失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private String queryDisplayName(Uri uri) {
        String name = uri.getLastPathSegment();
        try (android.database.Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                if (index >= 0) name = cursor.getString(index);
            }
        } catch (Exception ignored) { }
        return name == null ? "book.txt" : name;
    }

    private void openBook(String id) {
        JSONObject selected = null;
        JSONArray books = readBooks();
        for (int i = 0; i < books.length(); i++) {
            JSONObject item = books.optJSONObject(i);
            if (item != null && id.equals(item.optString("id"))) { selected = item; break; }
        }
        if (selected == null) return;
        File file = new File(getFilesDir(), selected.optString("file"));
        if (!file.isFile()) {
            Toast.makeText(this, "书籍文件不存在，请重新导入", Toast.LENGTH_LONG).show();
            return;
        }
        try {
            currentBookId = id;
            currentBookTitle = selected.optString("title", "未命名书籍");
            chapters = selected.optBoolean("epub") ? EpubBook.readChapters(file) : readText(file);
            if (chapters.isEmpty()) throw new Exception("书籍没有可显示的章节");
            currentChapter = Math.max(0, Math.min(chapters.size() - 1,
                    getPreferences(0).getInt("chapter_" + id, 0)));
            showReader();
        } catch (Exception e) {
            Toast.makeText(this, "打开失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private void showReader() {
        root = column();
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.addView(button("书架", v -> showLibrary()), new LinearLayout.LayoutParams(0, -2, 1));
        top.addView(button("上一章", v -> changeChapter(-1)), new LinearLayout.LayoutParams(0, -2, 1));
        top.addView(button("下一章", v -> changeChapter(1)), new LinearLayout.LayoutParams(0, -2, 1));
        root.addView(top);
        root.addView(title(currentBookTitle));
        TextView chapterTitle = label("");
        chapterTitle.setTypeface(null, Typeface.BOLD);
        chapterTitle.setTextSize(20);
        root.addView(chapterTitle);
        chapterBody = label("");
        chapterBody.setTextSize(18);
        chapterBody.setLineSpacing(10f, 1f);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(chapterBody);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(root);
        scroll.setOnScrollChangeListener((View view, int x, int y, int oldX, int oldY) ->
                getPreferences(0).edit().putInt(scrollKey(), y).apply());
        renderChapter(chapterTitle, scroll);
    }

    private void renderChapter(TextView heading, ScrollView scroll) {
        Chapter chapter = chapters.get(currentChapter);
        heading.setText(chapter.title);
        chapterBody.setText(Html.fromHtml(chapter.content, Html.FROM_HTML_MODE_COMPACT));
        int savedScroll = getPreferences(0).getInt(scrollKey(), 0);
        scroll.post(() -> scroll.scrollTo(0, savedScroll));
        getPreferences(0).edit().putInt("chapter_" + currentBookId, currentChapter).apply();
    }

    private void changeChapter(int offset) {
        int next = currentChapter + offset;
        if (next < 0 || next >= chapters.size()) return;
        currentChapter = next;
        TextView heading = (TextView) root.getChildAt(2);
        ScrollView scroll = (ScrollView) root.getChildAt(3);
        renderChapter(heading, scroll);
    }

    private List<Chapter> readText(File file) throws Exception {
        String text = new String(java.nio.file.Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
        return Collections.singletonList(new Chapter(file.getName(), "<pre>" + escapeHtml(text) + "</pre>"));
    }

    private String scrollKey() { return "scroll_" + currentBookId + "_" + currentChapter; }

    private JSONArray readBooks() {
        String raw = getPreferences(0).getString("books", "[]");
        try { return new JSONArray(raw); } catch (Exception ignored) { return new JSONArray(); }
    }

    private LinearLayout column() {
        LinearLayout view = new LinearLayout(this);
        view.setOrientation(LinearLayout.VERTICAL);
        view.setPadding(20, 16, 20, 16);
        return view;
    }

    private TextView label(String text) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(17);
        view.setPadding(8, 12, 8, 12);
        return view;
    }

    private TextView title(String text) {
        TextView view = label(text);
        view.setTextSize(24);
        view.setTypeface(null, Typeface.BOLD);
        return view;
    }

    private Button button(String text, View.OnClickListener listener) {
        Button view = new Button(this);
        view.setText(text);
        view.setOnClickListener(listener);
        return view;
    }

    private static String stripExtension(String name) {
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) : name;
    }

    private static String escapeHtml(String value) {
        return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
    }

    private static final class Chapter {
        final String title;
        final String content;
        Chapter(String title, String content) { this.title = title; this.content = content; }
    }

    /** Reads EPUB spine order and converts chapter XHTML into text for the first reader slice. */
    private static final class EpubBook {
        static String readTitle(File file) throws Exception {
            String opfPath = findOpfPath(file);
            try (ZipFile zip = new ZipFile(file)) {
                ZipEntry opf = zip.getEntry(opfPath);
                try (InputStream in = zip.getInputStream(opf)) {
                    XmlPullParser parser = parser(in);
                    while (parser.next() != XmlPullParser.END_DOCUMENT) {
                        if (parser.getEventType() == XmlPullParser.START_TAG && "title".equals(parser.getName())) {
                            String title = parser.nextText().trim();
                            if (!title.isEmpty()) return title;
                        }
                    }
                }
            }
            return stripExtension(file.getName());
        }

        static List<Chapter> readChapters(File file) throws Exception {
            String opfPath = findOpfPath(file);
            String opfDir = opfPath.contains("/") ? opfPath.substring(0, opfPath.lastIndexOf('/') + 1) : "";
            List<String[]> manifest = new ArrayList<>();
            List<String> spine = new ArrayList<>();
            try (ZipFile zip = new ZipFile(file)) {
                ZipEntry opf = zip.getEntry(opfPath);
                if (opf == null) throw new Exception("EPUB 缺少 OPF 文件");
                try (InputStream in = zip.getInputStream(opf)) {
                    XmlPullParser parser = parser(in);
                    while (parser.next() != XmlPullParser.END_DOCUMENT) {
                        if (parser.getEventType() != XmlPullParser.START_TAG) continue;
                        if ("item".equals(parser.getName())) {
                            String id = attr(parser, "id");
                            String href = attr(parser, "href");
                            String media = attr(parser, "media-type");
                            if (!id.isEmpty() && !href.isEmpty() && (media.contains("xhtml") || media.contains("html")))
                                manifest.add(new String[]{id, href});
                        } else if ("itemref".equals(parser.getName())) {
                            String idref = attr(parser, "idref");
                            if (!idref.isEmpty()) spine.add(idref);
                        }
                    }
                }
                List<Chapter> result = new ArrayList<>();
                for (String id : spine) {
                    String href = null;
                    for (String[] item : manifest) if (id.equals(item[0])) { href = item[1]; break; }
                    if (href == null) continue;
                    String entryName = safeZipPath(opfDir, href);
                    ZipEntry entry = zip.getEntry(entryName);
                    if (entry == null || entry.isDirectory()) continue;
                    String html;
                    try (InputStream in = zip.getInputStream(entry)) { html = new String(readAll(in), StandardCharsets.UTF_8); }
                    String title = extractTitle(html);
                    result.add(new Chapter(title.isEmpty() ? "第 " + (result.size() + 1) + " 章" : title, html));
                }
                return result;
            }
        }

        private static String findOpfPath(File file) throws Exception {
            try (ZipFile zip = new ZipFile(file)) {
                ZipEntry container = zip.getEntry("META-INF/container.xml");
                if (container == null) throw new Exception("文件不是有效 EPUB");
                try (InputStream in = zip.getInputStream(container)) {
                    XmlPullParser parser = parser(in);
                    while (parser.next() != XmlPullParser.END_DOCUMENT) {
                        if (parser.getEventType() == XmlPullParser.START_TAG && "rootfile".equals(parser.getName())) {
                            String path = attr(parser, "full-path");
                            if (!path.isEmpty()) return safeZipPath("", path);
                        }
                    }
                }
            }
            throw new Exception("EPUB 未声明 OPF 目录");
        }

        private static String extractTitle(String html) {
            try {
                XmlPullParser parser = parser(new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
                while (parser.next() != XmlPullParser.END_DOCUMENT) {
                    if (parser.getEventType() == XmlPullParser.START_TAG && "title".equalsIgnoreCase(parser.getName()))
                        return parser.nextText().trim();
                }
            } catch (Exception ignored) { }
            return "";
        }

        private static XmlPullParser parser(InputStream in) throws Exception {
            XmlPullParserFactory factory = XmlPullParserFactory.newInstance();
            factory.setNamespaceAware(false);
            XmlPullParser parser = factory.newPullParser();
            parser.setInput(in, "UTF-8");
            return parser;
        }

        private static String attr(XmlPullParser parser, String name) {
            String value = parser.getAttributeValue(null, name);
            return value == null ? "" : value;
        }

        private static String safeZipPath(String base, String relative) throws Exception {
            String path = relative.split("#", 2)[0].split("\\?", 2)[0];
            java.util.ArrayDeque<String> parts = new java.util.ArrayDeque<>();
            String combined = (base + path).replace('\\', '/');
            for (String part : combined.split("/")) {
                if (part.isEmpty() || ".".equals(part)) continue;
                if ("..".equals(part)) {
                    if (parts.isEmpty()) throw new Exception("EPUB 路径越界");
                    parts.removeLast();
                } else parts.addLast(part);
            }
            return String.join("/", parts);
        }

        private static byte[] readAll(InputStream in) throws Exception {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int count;
            while ((count = in.read(buffer)) >= 0) out.write(buffer, 0, count);
            return out.toByteArray();
        }
    }
}
