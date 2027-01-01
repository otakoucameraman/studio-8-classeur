// L'application iPad : la page Looks et Montage, rangée dans l'application, sans réseau ni navigateur.
import AVFoundation
import UIKit
import UniformTypeIdentifiers
import WebKit

/// Sert les fichiers rangés dans l'application, à l'adresse studio8://app/.
final class Fichiers: NSObject, WKURLSchemeHandler {
    let base = Bundle.main.bundleURL.appendingPathComponent("site").standardizedFileURL

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url!
        let nom = url.path.isEmpty || url.path == "/" ? "index.html" : String(url.path.dropFirst())
        let f = base.appendingPathComponent(nom).standardizedFileURL
        guard f.path.hasPrefix(base.path + "/"), let d = try? Data(contentsOf: f) else {
            task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!)
            task.didFinish()
            return
        }
        let type = UTType(filenameExtension: f.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        let texte = type.hasPrefix("text/") ? "; charset=utf-8" : ""
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                        headerFields: ["Content-Type": type + texte, "Content-Length": "\(d.count)"])!)
        task.didReceive(d)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class Ecran: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private var vue: WKWebView!
    private var recus: [ObjectIdentifier: URL] = [:]

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        let fond = UIColor(red: 0.08, green: 0.08, blue: 0.08, alpha: 1)
        view.backgroundColor = fond
        let c = WKWebViewConfiguration()
        c.setURLSchemeHandler(Fichiers(), forURLScheme: "studio8")
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = []
        // La page sait alors qu'elle est une application : marges de l'écran, pas de conseil « Sur l'écran d'accueil ».
        c.userContentController.addUserScript(WKUserScript(
            source: "Object.defineProperty(navigator,'standalone',{value:true})", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #if ESSAI
        c.userContentController.add(self, name: "essai")
        #endif
        vue = WKWebView(frame: view.bounds, configuration: c)
        vue.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        vue.isOpaque = false
        vue.backgroundColor = fond
        vue.scrollView.contentInsetAdjustmentBehavior = .never
        vue.scrollView.isScrollEnabled = false
        vue.navigationDelegate = self
        vue.uiDelegate = self
        view.addSubview(vue)
        vue.load(URLRequest(url: URL(string: "studio8://app/")!))
    }

    // iPadOS ferme parfois la page quand la mémoire manque : on la rouvre, le projet est enregistré au fur et à mesure.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if a.shouldPerformDownload { return decisionHandler(.download) }
        if let u = a.request.url, u.scheme == "https" {
            UIApplication.shared.open(u)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    // Un fichier exporté : on demande où l'enregistrer (Photos, Fichiers, AirDrop…).
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }

    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename nom: String, completionHandler: @escaping (URL?) -> Void) {
        let dossier = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: dossier, withIntermediateDirectories: true)
        let f = dossier.appendingPathComponent((nom as NSString).lastPathComponent)
        recus[ObjectIdentifier(d)] = f
        completionHandler(f)
    }

    func downloadDidFinish(_ d: WKDownload) {
        guard let f = recus.removeValue(forKey: ObjectIdentifier(d)) else { return }
        let p = UIActivityViewController(activityItems: [f], applicationActivities: nil)
        p.popoverPresentationController?.sourceView = view
        p.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: 60, width: 1, height: 1)
        p.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: f.deletingLastPathComponent()) }
        present(p, animated: true)
    }

    func download(_ d: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        recus.removeValue(forKey: ObjectIdentifier(d))
        message("L'enregistrement n'a pas marché : \(error.localizedDescription)", nil) { _ in }
    }

    // Les messages et les questions de la page.
    private func message(_ t: String, _ annuler: String?, _ fin: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: t, preferredStyle: .alert)
        if let annuler { a.addAction(UIAlertAction(title: annuler, style: .cancel) { _ in fin(false) }) }
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in fin(true) })
        present(a, animated: true)
    }

    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        message(m, nil) { _ in completionHandler() }
    }

    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        message(m, "Annuler", completionHandler)
    }

    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt p: String, defaultText: String?, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = UIAlertController(title: nil, message: p, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: "Annuler", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(a.textFields?.first?.text) })
        present(a, animated: true)
    }

    #if ESSAI
    func noter(_ t: String) {
        let f = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("essai.txt")
        let avant = (try? String(contentsOf: f, encoding: .utf8)) ?? ""
        try? (avant + t + "\n").write(to: f, atomically: true, encoding: .utf8)
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { noter("\(m.body)") }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { noter("RATÉ page : \(e)") }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        noter("page ouverte")
        let js = try! String(contentsOf: Bundle.main.url(forResource: "essai", withExtension: "js")!, encoding: .utf8)
        webView.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { r in
            switch r {
            case .success(let v): self.noter("FINI \(v)")
            case .failure(let e): self.noter("RATÉ \((e as NSError).userInfo)")
            }
        }
    }
    #endif
}

@main
final class App: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ a: UIApplication, didFinishLaunchingWithOptions o: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Le son du montage s'entend même si l'iPad est en silencieux.
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        window = UIWindow(frame: UIScreen.main.bounds)
        window?.rootViewController = Ecran()
        window?.makeKeyAndVisible()
        return true
    }
}

#if ESSAI
extension Ecran: WKScriptMessageHandler {}
#endif
