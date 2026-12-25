#import "NgaExtBridge.h"

static NSString *const kNgaExtHandler = @"ngaext";
static const NSUInteger kMaxResponseBytes = 8 * 1024 * 1024;

@interface NgaExtBridge () <NSURLSessionTaskDelegate>
@property (nonatomic, strong) NSURLSession *session;
@property (nonatomic, strong) NSMutableDictionary<NSNumber *, NSArray<NSString *> *> *taskExtraHosts;
@property (nonatomic, strong) NSLock *lock;
- (BOOL)isAllowedURL:(NSURL *)url extraHosts:(NSArray<NSString *> *)extraHosts;
- (void)sendToWebView:(WKWebView *)webView cbId:(NSString *)cbId response:(NSDictionary *)response;
@end

@implementation NgaExtBridge

+ (instancetype)shared {
    static NgaExtBridge *shared = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ shared = [[NgaExtBridge alloc] init]; });
    return shared;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _taskExtraHosts = [NSMutableDictionary dictionary];
        _lock = [[NSLock alloc] init];
        NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration defaultSessionConfiguration];
        cfg.timeoutIntervalForRequest = 25.0;
        cfg.timeoutIntervalForResource = 35.0;
        _session = [NSURLSession sessionWithConfiguration:cfg delegate:self delegateQueue:nil];
    }
    return self;
}

- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message {
    if (![message.name isEqualToString:kNgaExtHandler]) return;
    NSDictionary *body = [message.body isKindOfClass:[NSDictionary class]] ? message.body : nil;
    NSString *cbId = body[@"cbId"];
    NSString *urlString = body[@"url"];
    if (![cbId isKindOfClass:[NSString class]] || ![urlString isKindOfClass:[NSString class]]) return;

    NSArray<NSString *> *extraHosts = [body[@"extraHosts"] isKindOfClass:[NSArray class]] ? body[@"extraHosts"] : @[];
    BOOL isPlain = [body[@"plain"] boolValue];
    NSURL *url = [NSURL URLWithString:urlString];
    if (![self isAllowedURL:url extraHosts:extraHosts]) {
        [self sendToWebView:message.webView cbId:cbId response:@{@"ok": @NO, @"error": @"不支持的链接域名"}];
        return;
    }

    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url
                                                       cachePolicy:NSURLRequestReloadIgnoringLocalCacheData
                                                   timeoutInterval:25.0];
    if (isPlain) {
        [req setValue:@"text/plain,*/*" forHTTPHeaderField:@"Accept"];
    } else {
        [req setValue:@"JSONHttpRequest" forHTTPHeaderField:@"X-Requested-With"];
        [req setValue:@"application/json" forHTTPHeaderField:@"Accept"];
    }
    [req setValue:@"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
                   @"AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
        forHTTPHeaderField:@"User-Agent"];

    __weak NgaExtBridge *weakSelf = self;
    __weak WKWebView *weakWebView = message.webView;
    __block NSURLSessionDataTask *task = nil;
    task = [self.session dataTaskWithRequest:req
        completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            NgaExtBridge *strongSelf = weakSelf;
            if (!strongSelf) return;
            if (task) {
                [strongSelf.lock lock];
                [strongSelf.taskExtraHosts removeObjectForKey:@(task.taskIdentifier)];
                [strongSelf.lock unlock];
            }
            WKWebView *wv = weakWebView;
            if (!wv) return;
            if (error) {
                [strongSelf sendToWebView:wv cbId:cbId
                           response:@{@"ok": @NO, @"error": error.localizedDescription ?: @"网络错误"}];
                return;
            }
            if (response.URL && ![strongSelf isAllowedURL:response.URL extraHosts:extraHosts]) {
                [strongSelf sendToWebView:wv cbId:cbId
                           response:@{@"ok": @NO, @"error": @"重定向目标不在信任域名白名单内"}];
                return;
            }
            NSHTTPURLResponse *http = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
            if (http && http.statusCode != 200) {
                [strongSelf sendToWebView:wv cbId:cbId
                           response:@{@"ok": @NO, @"error": [NSString stringWithFormat:@"HTTP %ld", (long)http.statusCode]}];
                return;
            }
            if (data.length > kMaxResponseBytes) {
                [strongSelf sendToWebView:wv cbId:cbId response:@{@"ok": @NO, @"error": @"响应过大"}];
                return;
            }
            NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
            if (!text.length) {
                [strongSelf sendToWebView:wv cbId:cbId response:@{@"ok": @NO, @"error": @"空响应"}];
                return;
            }
            if ([text hasPrefix:@"\uFEFF"]) text = [text substringFromIndex:1];
            NSString *trimmed = [text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
            if (!isPlain && ![trimmed hasPrefix:@"{"]) {
                [strongSelf sendToWebView:wv cbId:cbId
                           response:@{@"ok": @NO, @"error": @"站点返回了非 PrivateBin 内容（可能正在维护或被拦截）"}];
                return;
            }
            [strongSelf sendToWebView:wv cbId:cbId response:@{@"ok": @YES, @"body": text}];
        }];

    if (task) {
        [self.lock lock];
        self.taskExtraHosts[@(task.taskIdentifier)] = extraHosts;
        [self.lock unlock];
        [task resume];
    }
}

- (void)URLSession:(NSURLSession *)session
              task:(NSURLSessionTask *)task
willPerformHTTPRedirection:(NSHTTPURLResponse *)response
        newRequest:(NSURLRequest *)request
 completionHandler:(void (^)(NSURLRequest * _Nullable))completionHandler {
    [self.lock lock];
    NSArray<NSString *> *extra = self.taskExtraHosts[@(task.taskIdentifier)];
    [self.lock unlock];
    if ([self isAllowedURL:request.URL extraHosts:extra]) {
        completionHandler(request);
    } else {
        completionHandler(nil);
    }
}

- (BOOL)isAllowedURL:(NSURL *)url extraHosts:(NSArray<NSString *> *)extraHosts {
    if (!url) return NO;
    NSString *scheme = url.scheme.lowercaseString;
    if (![scheme isEqualToString:@"https"]) return NO;
    NSString *host = url.host.lowercaseString;
    if (!host.length) return NO;
    if ([host isEqualToString:@"disroot.org"] || [host hasSuffix:@".disroot.org"]) return YES;
    static NSSet<NSString *> *kBuiltinHosts;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        kBuiltinHosts = [NSSet setWithArray:@[
            @"paste.to", @"notes.henr.ee", @"privatebin.net", @"paste.mozilla.org", @"bin.idrix.fr",
            @"paste.plus", @"privatebin.cc", @"anonpaste.org", @"0bin.ch", @"bin.bloat.cat", @"bin.0xfc.de", @"bin.2255.me",
            @"bin.outv.im", @"bin.garbaye.fr", @"0g.gg", @"0.0g.gg", @"03c.de", @"paste.utilibre.org", @"paste.coalserver.de",
            @"paste.dunkelheit.org", @"paste.encrypt.co.il", @"privatebin.oxidizer.de", @"privatebin.unige.ch", @"p.bittenbyt.es",
            @"rentry.co", @"rentry.org", @"pastebin.com", @"dpaste.org", @"dpaste.com", @"paste.rs", @"paste.ee",
            @"pastes.io", @"paste.debian.net", @"bpa.st", @"pastecode.io", @"paste.c-net.org", @"termbin.com", @"hastebin.com", @"paste.centos.org"
        ]];
    });
    if ([kBuiltinHosts containsObject:host]) return YES;
    for (id item in extraHosts) {
        if (![item isKindOfClass:[NSString class]]) continue;
        NSString *eh = [((NSString *)item) stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]].lowercaseString;
        if (eh.length >= 3 && [eh isEqualToString:host]) return YES;
    }
    return NO;
}

- (void)sendToWebView:(WKWebView *)webView cbId:(NSString *)cbId response:(NSDictionary *)response {
    if (!webView) return;
    NSData *data = [NSJSONSerialization dataWithJSONObject:response options:0 error:nil];
    if (!data) return;
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    NSArray *args = @[cbId ?: @"", json ?: @"{}"];
    NSData *argsData = [NSJSONSerialization dataWithJSONObject:args options:0 error:nil];
    if (!argsData) return;
    NSString *argsString = [[NSString alloc] initWithData:argsData encoding:NSUTF8StringEncoding];
    NSString *js = [NSString stringWithFormat:@"window.__ngaext&&window.__ngaext.onResult.apply(null,%@);", argsString];
    dispatch_async(dispatch_get_main_queue(), ^{
        [webView evaluateJavaScript:js completionHandler:^(id result, NSError *error) {
            if (error) NSLog(@"[ngaext] onResult error: %@", error);
        }];
    });
}

@end
