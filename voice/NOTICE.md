# 月光语音

[超文普通话模型](https://huggingface.co/csukuangfj2/vits-piper-zh_CN-chaowen-medium-int8/tree/19375e11252db7afffa04181e114adab3db4219b) 使用原有的量化权重、音素表和词典，数据集说明见 MODEL_CARD。服务端通过 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 生成 22050 Hz 单声道音频。

模型依次拼接 zh_CN-chaowen-medium.onnx、tokens.txt、lexicon.txt，再经 gzip 和 Base64 编码，按 960000 个字符拆分。model.mjs 包含原始长度和校验值。客户端只获取合成后的 WAV。设置 TTS_DISABLED=1 可关闭内置模型。
