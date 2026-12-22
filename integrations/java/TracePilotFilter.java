import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

/**
 * TracePilot Spring Boot / Servlet Filter (zero external dependencies).
 *
 * Status: Provided as a lightweight adapter template.
 * NOTE: Runtime verification requires Java 17+ / Spring Boot 3+ (not executed in the
 * local build environment because Java was not installed when TracePilot v0.2.0 was packaged).
 *
 * Never modifies responses or logs Authorization / Cookie headers or request bodies.
 */
public class TracePilotFilter implements Filter {

    private final String collectorUrl;
    private final String token;
    private final HttpClient client;

    public TracePilotFilter() {
        this(
            System.getenv().getOrDefault("TRACEPILOT_URL", "http://127.0.0.1:47832/__tracepilot/event"),
            System.getenv().getOrDefault("TRACEPILOT_TOKEN", "")
        );
    }

    public TracePilotFilter(String collectorUrl, String token) {
        this.collectorUrl = collectorUrl;
        this.token = token == null ? "" : token;
        this.client = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(1))
            .build();
    }

    @Override
    public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
            throws IOException, ServletException {
        if (!(request instanceof HttpServletRequest req) || !(response instanceof HttpServletResponse res)) {
            chain.doFilter(request, response);
            return;
        }

        try {
            chain.doFilter(request, response);
            int status = res.getStatus();
            if (status >= 400) {
                sendEvent(req.getMethod(), req.getRequestURI(), status, "HTTP " + status, null);
            }
        } catch (Exception ex) {
            StackTraceElement appFrame = findFirstAppFrame(ex.getStackTrace());
            sendEvent(
                req.getMethod(),
                req.getRequestURI(),
                500,
                ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName(),
                appFrame
            );
            throw ex;
        }
    }

    private StackTraceElement findFirstAppFrame(StackTraceElement[] frames) {
        if (frames == null) return null;
        for (StackTraceElement frame : frames) {
            String name = frame.getClassName();
            if (!name.startsWith("java.") && !name.startsWith("org.springframework.") && !name.startsWith("jakarta.")) {
                return frame;
            }
        }
        return null;
    }

    private void sendEvent(String method, String endpoint, int statusCode, String message, StackTraceElement frame) {
        try {
            String fileJson = frame != null && frame.getFileName() != null
                ? "\"" + escapeJson(frame.getFileName()) + "\""
                : "null";
            String lineJson = frame != null && frame.getLineNumber() > 0
                ? String.valueOf(frame.getLineNumber())
                : "null";

            String body = "{"
                + "\"language\":\"java\","
                + "\"framework\":\"spring-boot\","
                + "\"method\":\"" + escapeJson(method) + "\","
                + "\"endpoint\":\"" + escapeJson(endpoint) + "\","
                + "\"statusCode\":" + statusCode + ","
                + "\"message\":\"" + escapeJson(message) + "\","
                + "\"filePath\":" + fileJson + ","
                + "\"line\":" + lineJson + ","
                + "\"expectedFailure\":" + (statusCode >= 400 && statusCode < 500)
                + "}";

            HttpRequest.Builder builder = HttpRequest.newBuilder()
                .uri(URI.create(collectorUrl))
                .timeout(Duration.ofSeconds(1))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body));

            if (!token.isEmpty()) {
                builder.header("x-tracepilot-token", token);
            }

            // Fire-and-forget so backend latency is never affected.
            client.sendAsync(builder.build(), HttpResponse.BodyHandlers.discarding());
        } catch (Exception ignored) {
            // Never disrupt user backend traffic if TracePilot is closed.
        }
    }

    private String escapeJson(String value) {
        if (value == null) return "";
        return value
            .replace("\\", "\\\\")
            .replace("\"", "\\\"")
            .replace("\n", "\\n")
            .replace("\r", "\\r");
    }
}
