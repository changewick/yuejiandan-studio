import {splitIntoParagraphsAsync} from './textParser';

interface ParseWorkerRequest {
  id: number;
  rawText: string;
}

self.onmessage = async (event: MessageEvent<ParseWorkerRequest>) => {
  const {id, rawText} = event.data;
  try {
    const paragraphs = await splitIntoParagraphsAsync(rawText, {
      onProgress: (percent) => {
        self.postMessage({id, type: 'progress', percent});
      },
    });
    self.postMessage({id, type: 'done', paragraphs});
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      message: err instanceof Error ? err.message : '文本解析失败',
    });
  }
};
