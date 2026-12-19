"""YOLOv8n ONNX export (FP32 + FP16) and ONNX Runtime inference wrapper."""

from __future__ import annotations

import argparse
import os
import shutil
import site
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
import onnx

_DLL_DIR_HANDLES: list[object] = []
_CUDA_DLLS_REGISTERED = False


def register_cuda_dll_directories() -> list[str]:
    """Register Windows CUDA/cuDNN DLL directories (torch/lib, nvidia/*, CUDA_PATH) before ORT loads."""
    global _CUDA_DLLS_REGISTERED
    if _CUDA_DLLS_REGISTERED or sys.platform != "win32":
        return []

    candidates: list[Path] = []
    site_roots: list[Path] = [Path(sys.prefix) / "Lib" / "site-packages"]
    try:
        site_roots.extend(Path(p) for p in site.getsitepackages())
    except Exception:
        pass

    seen_roots: set[Path] = set()
    for root in site_roots:
        try:
            resolved = root.resolve()
        except OSError:
            continue
        if resolved in seen_roots or not resolved.exists():
            continue
        seen_roots.add(resolved)
        candidates.append(resolved / "torch" / "lib")
        nvidia_dir = resolved / "nvidia"
        if nvidia_dir.is_dir():
            for pkg in sorted(nvidia_dir.iterdir()):
                candidates.append(pkg / "bin")
                candidates.append(pkg / "lib")

    cuda_path = os.environ.get("CUDA_PATH")
    if cuda_path:
        candidates.append(Path(cuda_path) / "bin")

    added: list[str] = []
    current_path_entries = set(os.environ.get("PATH", "").split(os.pathsep))
    add_dll_dir = getattr(os, "add_dll_directory", None)

    for directory in candidates:
        if not directory.is_dir():
            continue
        dir_str = str(directory)
        if dir_str in added:
            continue
        if add_dll_dir is not None:
            try:
                _DLL_DIR_HANDLES.append(add_dll_dir(dir_str))
            except OSError:
                pass
        if dir_str not in current_path_entries:
            os.environ["PATH"] = dir_str + os.pathsep + os.environ.get("PATH", "")
            current_path_entries.add(dir_str)
        added.append(dir_str)

    _CUDA_DLLS_REGISTERED = True
    return added


register_cuda_dll_directories()

import onnxruntime as ort  # noqa: E402

from backend.app.schemas.telemetry import DetectionItem  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_MODELS_DIR = REPO_ROOT / "models"

COCO_CLASSES: tuple[str, ...] = (
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck",
    "boat", "traffic light", "fire hydrant", "stop sign", "parking meter", "bench",
    "bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra",
    "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
    "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove",
    "skateboard", "surfboard", "tennis racket", "bottle", "wine glass", "cup",
    "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
    "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch",
    "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse",
    "remote", "keyboard", "cell phone", "microwave", "oven", "toaster", "sink",
    "refrigerator", "book", "clock", "vase", "scissors", "teddy bear", "hair drier",
    "toothbrush",
)


@dataclass(frozen=True)
class ExportResult:
    """Paths and status of exported YOLOv8n ONNX artifacts."""

    fp32_path: Path
    fp16_path: Path | None
    fp16_error: str | None = None


@dataclass(frozen=True)
class YoloInferenceResult:
    """Real detections and wall-clock timings for a single frame."""

    detections: list[DetectionItem]
    preprocess_ms: float
    infer_ms: float


def export_yolov8n_onnx(
    models_dir: Path | None = None,
    export_fp16: bool = True,
    force: bool = False,
) -> ExportResult:
    """Download/export pretrained yolov8n.pt to FP32 and (if supported) FP16 ONNX."""
    out_dir = models_dir or DEFAULT_MODELS_DIR
    out_dir.mkdir(parents=True, exist_ok=True)
    fp32_path = out_dir / "yolov8n_fp32.onnx"
    fp16_path = out_dir / "yolov8n_fp16.onnx"

    if force or not fp32_path.exists():
        from ultralytics import YOLO

        pt_path = out_dir / "yolov8n.pt"
        model = YOLO(str(pt_path))
        exported = Path(
            model.export(
                format="onnx",
                imgsz=640,
                opset=17,
                simplify=False,
                dynamic=False,
            )
        )
        if exported.resolve() != fp32_path.resolve():
            shutil.move(str(exported), str(fp32_path))

    fp16_out: Path | None = None
    fp16_err: str | None = None
    if export_fp16:
        if not force and fp16_path.exists():
            fp16_out = fp16_path
        else:
            try:
                from onnxruntime.transformers import float16

                model_fp32 = onnx.load(str(fp32_path))
                model_fp16 = float16.convert_float_to_float16(
                    model_fp32, keep_io_types=True
                )
                onnx.save(model_fp16, str(fp16_path))
                fp16_out = fp16_path
            except Exception as exc:  # pragma: no cover - platform dependent
                fp16_err = str(exc)
                fp16_out = None

    return ExportResult(fp32_path=fp32_path, fp16_path=fp16_out, fp16_error=fp16_err)


class YoloOnnxDetector:
    """ONNX Runtime YOLOv8n wrapper with CUDA Graph + IOBinding and CPU fallback."""

    def __init__(
        self,
        model_path: str | Path,
        conf_threshold: float = 0.25,
        iou_threshold: float = 0.45,
        prefer_cuda: bool = True,
    ) -> None:
        self.model_path = Path(model_path)
        if not self.model_path.exists():
            raise FileNotFoundError(f"ONNX model not found: {self.model_path}")

        self.conf_threshold = conf_threshold
        self.iou_threshold = iou_threshold
        self._infer_lock = threading.Lock()
        self.cuda_graph_enabled = False
        self.warmup_iterations_completed = 0
        self._io_binding: ort.IOBinding | None = None
        self._gpu_input: ort.OrtValue | None = None
        self._gpu_output: ort.OrtValue | None = None

        self.session = self._create_session(prefer_cuda=prefer_cuda, enable_cuda_graph=True)
        self.active_provider = self.session.get_providers()[0]

        input_meta = self.session.get_inputs()[0]
        output_meta = self.session.get_outputs()[0]
        self.input_name = input_meta.name
        self.output_name = output_meta.name
        self.input_height = int(input_meta.shape[2])
        self.input_width = int(input_meta.shape[3])
        self.input_dtype = (
            np.float16 if input_meta.type == "tensor(float16)" else np.float32
        )
        self.output_dtype = (
            np.float16 if output_meta.type == "tensor(float16)" else np.float32
        )
        self.output_shape = [
            int(dim) if isinstance(dim, int) and dim > 0 else 1 for dim in output_meta.shape
        ]
        self._input_buf = np.empty(
            (1, 3, self.input_height, self.input_width), dtype=self.input_dtype
        )
        self._warmup()

    def _create_session(
        self, prefer_cuda: bool, enable_cuda_graph: bool = True
    ) -> ort.InferenceSession:
        register_cuda_dll_directories()
        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        available = set(ort.get_available_providers())

        if prefer_cuda and "CUDAExecutionProvider" in available:
            cuda_opts: dict[str, str] = {
                "cudnn_conv_algo_search": "HEURISTIC",
                "cudnn_conv_use_max_workspace": "1",
                "do_copy_in_default_stream": "1",
            }
            if enable_cuda_graph:
                cuda_opts["enable_cuda_graph"] = "1"
            try:
                sess = ort.InferenceSession(
                    str(self.model_path),
                    sess_options=sess_opts,
                    providers=[
                        ("CUDAExecutionProvider", cuda_opts),
                        "CPUExecutionProvider",
                    ],
                )
                self.cuda_graph_enabled = (
                    enable_cuda_graph
                    and sess.get_providers()[0] == "CUDAExecutionProvider"
                )
                return sess
            except Exception:
                if enable_cuda_graph:
                    return self._create_session(
                        prefer_cuda=True, enable_cuda_graph=False
                    )

        self.cuda_graph_enabled = False
        return ort.InferenceSession(
            str(self.model_path),
            sess_options=sess_opts,
            providers=["CPUExecutionProvider"],
        )

    def _setup_io_binding(self) -> None:
        self._io_binding = None
        self._gpu_input = None
        self._gpu_output = None
        if self.active_provider != "CUDAExecutionProvider":
            return
        try:
            self._input_buf.fill(0)
            gpu_in = ort.OrtValue.ortvalue_from_numpy(self._input_buf, "cuda", 0)
            gpu_out = ort.OrtValue.ortvalue_from_shape_and_type(
                self.output_shape, self.output_dtype, "cuda", 0
            )
            io_binding = self.session.io_binding()
            io_binding.bind_ortvalue_input(self.input_name, gpu_in)
            io_binding.bind_ortvalue_output(self.output_name, gpu_out)
            self._gpu_input = gpu_in
            self._gpu_output = gpu_out
            self._io_binding = io_binding
        except Exception:
            self._io_binding = None
            self._gpu_input = None
            self._gpu_output = None

    def _run_session(self) -> np.ndarray:
        if (
            self._io_binding is not None
            and self._gpu_input is not None
            and self._gpu_output is not None
        ):
            self._gpu_input.update_inplace(self._input_buf)
            self.session.run_with_iobinding(self._io_binding)
            return self._gpu_output.numpy()
        return self.session.run(None, {self.input_name: self._input_buf})[0]

    def _warmup(self) -> None:
        self._input_buf.fill(0)
        self._setup_io_binding()
        try:
            # Capture CUDA Graph and warm cuDNN Tensor Core heuristics
            warmup_iters = 5 if self.active_provider == "CUDAExecutionProvider" else 2
            for _ in range(warmup_iters):
                self._run_session()
            self.warmup_iterations_completed += warmup_iters
        except Exception:
            if self.cuda_graph_enabled:
                self.session = self._create_session(
                    prefer_cuda=True, enable_cuda_graph=False
                )
                self.active_provider = self.session.get_providers()[0]
                self._setup_io_binding()
                try:
                    self._run_session()
                    self.warmup_iterations_completed += 1
                    return
                except Exception:
                    pass
            if self.active_provider != "CPUExecutionProvider":
                self.session = self._create_session(
                    prefer_cuda=False, enable_cuda_graph=False
                )
                self.active_provider = self.session.get_providers()[0]
                self._setup_io_binding()
                self._run_session()
                self.warmup_iterations_completed += 1
            else:
                raise

    def warmup(self, iterations: int = 25) -> int:
        """Execute unmeasured warmup iterations on the active ORT session to stabilize clocks."""
        if iterations <= 0:
            return 0
        with self._infer_lock:
            self._input_buf.fill(0)
            for _ in range(iterations):
                self._run_session()
            self.warmup_iterations_completed += iterations
        return iterations

    def _preprocess(self, frame_bgr: np.ndarray) -> tuple[float, float]:
        orig_h, orig_w = frame_bgr.shape[:2]
        if orig_w != self.input_width or orig_h != self.input_height:
            resized = cv2.resize(
                frame_bgr,
                (self.input_width, self.input_height),
                interpolation=cv2.INTER_LINEAR,
            )
        else:
            resized = frame_bgr
        b, g, r = cv2.split(resized)
        inv = np.float32(1.0 / 255.0)
        np.multiply(r, inv, out=self._input_buf[0, 0], casting="unsafe")
        np.multiply(g, inv, out=self._input_buf[0, 1], casting="unsafe")
        np.multiply(b, inv, out=self._input_buf[0, 2], casting="unsafe")
        return orig_w / float(self.input_width), orig_h / float(self.input_height)

    def _postprocess(
        self, raw_output: np.ndarray, scale_x: float, scale_y: float
    ) -> list[DetectionItem]:
        preds = np.squeeze(raw_output, axis=0)
        if preds.ndim != 2:
            return []

        # Fast path on C-contiguous (84, 8400) layout (~0.18 ms)
        if preds.shape[0] < preds.shape[1]:
            scores = preds[4:, :]
            max_scores = scores.max(axis=0)
            keep_idx = np.flatnonzero(max_scores >= self.conf_threshold)
            if keep_idx.size == 0:
                return []
            kept_scores = scores[:, keep_idx]
            class_ids_kept = np.argmax(kept_scores, axis=0)
            confs_kept = max_scores[keep_idx].astype(np.float32, copy=False)
            boxes_cxcywh = preds[:4, keep_idx].T.astype(np.float32, copy=False)
        else:
            scores = preds[:, 4:]
            max_scores = scores.max(axis=1)
            keep_idx = np.flatnonzero(max_scores >= self.conf_threshold)
            if keep_idx.size == 0:
                return []
            kept_scores = scores[keep_idx, :]
            class_ids_kept = np.argmax(kept_scores, axis=1)
            confs_kept = max_scores[keep_idx].astype(np.float32, copy=False)
            boxes_cxcywh = preds[keep_idx, :4].astype(np.float32, copy=False)

        x1 = (boxes_cxcywh[:, 0] - boxes_cxcywh[:, 2] * 0.5) * scale_x
        y1 = (boxes_cxcywh[:, 1] - boxes_cxcywh[:, 3] * 0.5) * scale_y
        w = boxes_cxcywh[:, 2] * scale_x
        h = boxes_cxcywh[:, 3] * scale_y

        boxes_xywh = np.stack([x1, y1, w, h], axis=1).tolist()
        indices = cv2.dnn.NMSBoxes(
            boxes_xywh,
            confs_kept.tolist(),
            self.conf_threshold,
            self.iou_threshold,
        )
        if len(indices) == 0:
            return []

        detections: list[DetectionItem] = []
        for idx in np.asarray(indices).flatten():
            bx, by, bw, bh = boxes_xywh[int(idx)]
            cid = int(class_ids_kept[int(idx)])
            label = COCO_CLASSES[cid] if cid < len(COCO_CLASSES) else f"class_{cid}"
            detections.append(
                DetectionItem(
                    label=label,
                    conf=round(float(confs_kept[int(idx)]), 4),
                    bbox_xyxy=(
                        round(float(bx), 1),
                        round(float(by), 1),
                        round(float(bx + bw), 1),
                        round(float(by + bh), 1),
                    ),
                )
            )
        return detections

    def infer(self, frame_bgr: np.ndarray) -> YoloInferenceResult:
        """Run real preprocess + ONNX Runtime CUDA Graph/IOBinding inference + NMS."""
        with self._infer_lock:
            t0 = time.perf_counter_ns()
            scale_x, scale_y = self._preprocess(frame_bgr)
            t1 = time.perf_counter_ns()
            raw_out = self._run_session()
            detections = self._postprocess(raw_out, scale_x, scale_y)
            t2 = time.perf_counter_ns()

        return YoloInferenceResult(
            detections=detections,
            preprocess_ms=(t1 - t0) / 1e6,
            infer_ms=(t2 - t1) / 1e6,
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Export YOLOv8n to FP32/FP16 ONNX.")
    parser.add_argument("--force", action="store_true", help="Re-export even if present.")
    parser.add_argument("--no-fp16", action="store_true", help="Skip FP16 conversion.")
    args = parser.parse_args()

    res = export_yolov8n_onnx(export_fp16=not args.no_fp16, force=args.force)
    print(f"FP32 ONNX: {res.fp32_path} ({res.fp32_path.stat().st_size / 1e6:.2f} MB)")
    if res.fp16_path is not None:
        print(f"FP16 ONNX: {res.fp16_path} ({res.fp16_path.stat().st_size / 1e6:.2f} MB)")
    elif res.fp16_error:
        print(f"FP16 skipped: {res.fp16_error}")

    detector = YoloOnnxDetector(res.fp32_path)
    sample = np.zeros((640, 640, 3), dtype=np.uint8)
    out = detector.infer(sample)
    print(
        f"Provider={detector.active_provider} | "
        f"preprocess={out.preprocess_ms:.2f}ms | infer={out.infer_ms:.2f}ms | "
        f"detections={len(out.detections)}"
    )


if __name__ == "__main__":
    main()
