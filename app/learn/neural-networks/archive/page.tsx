import ArchiveArticle from './archive-article';
import InlineExperiment from '../inline-experiment';
import HiddenSpace from '../hidden-space';
import LinearFit from '../linear-fit';

export const metadata={title:'神经网络基础 · SNN 学习实验室',description:'顺着一个个小问题阅读，在每一段就地操作、观察，理解神经元、非线性、损失与反向传播。'};

export default function Page(){
 return <ArchiveArticle
  fitExplore={<LinearFit mode="explore"/>}
  fitUpdate={<LinearFit mode="update"/>}
  neuron={<InlineExperiment id="neuron" title="手动调整一个神经元" instruction="先选择 b，略微增大，观察直线平移。所选点的两个输入代入同一公式，得到下方 z；背景是把许多输入都这样计算后的分类结果。"/>}
  perceptron={<InlineExperiment id="perceptron" title="让感知机纠正错误" instruction="点击“修正一个错分点”，观察本段图形和错分数量。也可以自动修正，再随时暂停。"/>}
  xorLimit={<InlineExperiment id="xor-limit" title="试试直线能做到哪里" instruction="这一段仍然只有一个线性阈值单元。调整本段参数，看看错误如何从一组点转移到另一组。"/>}
  layers={<InlineExperiment id="layers" title="拆开两层线性计算" instruction="选一个单元，再调整它的输入权重或偏置。观察这一块中的节点值和合并后的公式。"/>}
  activation={<InlineExperiment id="activation" title="比较线性与非线性" instruction="切换“直接传递”和“tanh 非线性”，直接看本段的分类区域与 h1 数值怎样改变。"/>}
  hiddenSpace={<HiddenSpace/>}
  loss={<InlineExperiment id="loss" title="看一个点的预测与损失" instruction="点击本段图中的点，或更换观察样本。真实标签、预测类别、p 和单点损失都在这一个块里。"/>}
  backprop={<InlineExperiment id="backprop" title="完成一次真实的网络更新" instruction="先“计算梯度”，再“应用参数更新”。这段自己的分类图、损失和参数读数会同步改变。"/>}
 />;
}
