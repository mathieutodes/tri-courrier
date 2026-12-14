# Modèles de reconnaissance avancée (PaddleOCR PP-OCRv6)

Modèles officiels PaddleOCR au format ONNX, **licence Apache-2.0**
(projet PaddlePaddle/PaddleOCR). Copiés tels quels depuis les archives
officielles référencées par `@paddleocr/paddleocr-js` 0.4.2 :

- `PP-OCRv6_tiny_det.tar` — détection des lignes de texte
- `PP-OCRv6_small_rec.tar` — reconnaissance (modèle principal)
- `PP-OCRv6_tiny_rec.tar` — reconnaissance légère (repli)

Source : `https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/<nom>_onnx_infer.tar`

Ils sont versionnés ici pour être **servis par Tri Courrier lui-même**
(`ocr/paddle/<version>/`, voir `vite.config.ts`) : aucun téléchargement
depuis un site tiers, ni à la construction ni sur les téléphones.
Les empreintes de `SHA256SUMS` sont vérifiées à chaque build.
